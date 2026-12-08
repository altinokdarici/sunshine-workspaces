import { createSign } from "node:crypto";
import { GithubToken } from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { err, ok, type Result } from "./result.js";
import type { Store } from "./store.js";

/** A GitHub App that mints Copilot tokens for a namespace. `privateKey` is the resolved PEM. */
export type GithubAppDef = {
  appId: number;
  privateKey: string;
  installation:
    | {
        owner: string;
      }
    | {
        id: number;
      };
  /** Installation token permissions; `organization_copilot_requests: read` is always added. */
  permissions?: Record<string, string> | undefined;
};

export type GithubDeps = {
  store: Store;
  apps: ReadonlyMap<string, GithubAppDef>;
  fetch?: typeof fetch;
  now?: () => Date;
  apiUrl?: string;
};

const JWT_REUSE_MARGIN_S = 120;
const INSTALLATION_TTL_MS = 5 * 60_000;

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** An RS256 app JWT, backdated 60 s for clock drift and valid 9 minutes. */
export const signAppJwt = (appId: number, privateKey: string, nowS: number) => {
  const exp = nowS + 540;
  const body = `${b64url({
    alg: "RS256",
    typ: "JWT",
  })}.${b64url({
    iat: nowS - 60,
    exp,
    iss: appId,
  })}`;
  const signature = createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url");
  return {
    jwt: `${body}.${signature}`,
    exp,
  };
};

/**
 * Mints short-lived GitHub App installation tokens per message and revokes
 * them when the message finishes. Revocation is best effort.
 */
export const createGithub = ({
  store,
  apps,
  fetch: fetchFn = fetch,
  now = () => new Date(),
  apiUrl = "https://api.github.com",
}: GithubDeps) => {
  const jwts = new Map<
    string,
    {
      jwt: string;
      exp: number;
    }
  >();
  const installations = new Map<
    string,
    {
      id: number;
      until: number;
    }
  >();
  /** Tokens handed out, by message id. */
  const issued = new Map<string, string[]>();

  const call = (
    path: string,
    init: RequestInit & {
      auth: string;
    },
  ) =>
    fetchFn(`${apiUrl}${path}`, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${init.auth}`,
        "user-agent": "workspaces",
        "x-github-api-version": "2022-11-28",
        ...(init.body
          ? {
              "content-type": "application/json",
            }
          : {}),
      },
    });

  const jwtFor = (namespace: string, app: GithubAppDef) => {
    const nowS = Math.floor(now().getTime() / 1000);
    const cached = jwts.get(namespace);
    if (cached && cached.exp - JWT_REUSE_MARGIN_S > nowS) {
      return cached.jwt;
    }
    const fresh = signAppJwt(app.appId, app.privateKey, nowS);
    jwts.set(namespace, fresh);
    return fresh.jwt;
  };

  const installationId = async (
    jwt: string,
    app: GithubAppDef,
  ): Promise<number | string | undefined> => {
    if ("id" in app.installation) {
      return app.installation.id;
    }
    const owner = app.installation.owner;
    const cached = installations.get(owner);
    if (cached && cached.until > now().getTime()) {
      return cached.id;
    }
    for (const kind of [
      "orgs",
      "users",
    ]) {
      const res = await call(`/${kind}/${encodeURIComponent(owner)}/installation`, {
        auth: jwt,
      });
      if (res.status === 404) {
        continue;
      }
      if (!res.ok) {
        return `installation lookup: ${res.status}`;
      }
      const { id } = (await res.json()) as {
        id: number;
      };
      installations.set(owner, {
        id,
        until: now().getTime() + INSTALLATION_TTL_MS,
      });
      return id;
    }
    return undefined;
  };

  const revoke = (token: string) =>
    call("/installation/token", {
      method: "DELETE",
      auth: token,
    }).then(
      (res) => res.status === 204 || res.status === 401,
      () => false,
    );

  return {
    /** A fresh installation token for a running message of `namespace`. */
    async token(
      _ctx: Ctx,
      namespace: string,
      key: string,
      messageId: string,
    ): Promise<Result<GithubToken>> {
      const app = apps.get(namespace);
      if (!app) {
        return err("NotFound", `Namespace '${namespace}' has no GitHub App configured`);
      }
      const message = await store.messages.get(namespace, key, messageId);
      if (message?.value.status !== "running") {
        return err("Conflict", `Message '${messageId}' is not running`);
      }
      try {
        const jwt = jwtFor(namespace, app);
        const id = await installationId(jwt, app);
        if (id === undefined) {
          return err("Unavailable", "GitHub App is not installed for the configured owner");
        }
        if (typeof id === "string") {
          return err("Unavailable", `GitHub ${id}`);
        }
        const res = await call(`/app/installations/${id}/access_tokens`, {
          method: "POST",
          auth: jwt,
          body: JSON.stringify({
            permissions: {
              ...app.permissions,
              organization_copilot_requests: "read",
            },
          }),
        });
        if (!res.ok) {
          return err("Unavailable", `GitHub token mint: ${res.status}`);
        }
        const raw = (await res.json()) as {
          token?: unknown;
          expires_at?: unknown;
        };
        const minted = GithubToken.parse({
          token: raw.token,
          expiresAt: raw.expires_at,
        });
        issued.set(messageId, [
          ...(issued.get(messageId) ?? []),
          minted.token,
        ]);
        return ok(minted);
      } catch (e) {
        return err("Unavailable", `GitHub: ${(e as Error).message}`);
      }
    },

    /** Revokes every token issued for `messageId`. Never throws. */
    async release(messageId: string): Promise<void> {
      const tokens = issued.get(messageId);
      issued.delete(messageId);
      await Promise.all((tokens ?? []).map(revoke));
    },
  };
};
