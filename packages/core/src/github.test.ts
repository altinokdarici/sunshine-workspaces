import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type GithubAppDef, signAppJwt } from "./github.js";
import { createCore } from "./index.js";

const ctx = {
  requestId: "test",
};
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: {
    type: "pkcs8",
    format: "pem",
  },
  publicKeyEncoding: {
    type: "spki",
    format: "pem",
  },
});

const decode = (part: string | undefined) =>
  JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8"));

type Call = {
  method: string;
  path: string;
  auth: string;
  body?: unknown;
};

/** A fake GitHub API: `routes` maps "METHOD /path" to a status and body. */
const fakeGithub = (
  routes: Record<
    string,
    [
      number,
      unknown?,
    ]
  >,
) => {
  const calls: Call[] = [];
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = new URL(url).pathname;
    const headers = init.headers as Record<string, string>;
    calls.push({
      method,
      path,
      auth: headers.authorization ?? "",
      ...(init.body
        ? {
            body: JSON.parse(String(init.body)),
          }
        : {}),
    });
    const [status, body] = routes[`${method} ${path}`] ?? [
      404,
    ];
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
    });
  }) as typeof fetch;
  return {
    calls,
    fetchFn,
  };
};

const tokenRoute = (
  n = 1,
): [
  number,
  unknown,
] => [
  201,
  {
    token: `ghs_${n}`,
    expires_at: "2026-01-01T01:00:00Z",
  },
];

const setup = async (
  routes: Record<
    string,
    [
      number,
      unknown?,
    ]
  >,
  installation: GithubAppDef["installation"],
) => {
  let clock = new Date("2026-01-01T00:00:00Z");
  const gh = fakeGithub(routes);
  const core = createCore({
    now: () => clock,
    fetch: gh.fetchFn,
    namespaces: [
      {
        name: "n",
        labels: {},
        defaultTtl: "P14D",
        box: {
          type: "fake",
          image: "img",
        },
        copilot: {
          githubApp: {
            appId: 42,
            privateKey,
            installation,
            permissions: {
              contents: "write",
            },
          },
        },
      },
      {
        name: "plain",
        labels: {},
        defaultTtl: "P14D",
        box: {
          type: "fake",
          image: "img",
        },
      },
    ],
  });
  await core.workspaces.create(ctx, "n", "w", {});
  const sent = await core.messages.send(ctx, "n", "w", {
    text: "hi",
  });
  if (!sent.ok) {
    throw new Error("send failed");
  }
  await core.messages.next(ctx, "n", "w", 0);
  return {
    core,
    calls: gh.calls,
    id: sent.value.id,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
  };
};

describe("signAppJwt", () => {
  it("signs an RS256 JWT backdated 60 s and valid 9 minutes", () => {
    const { jwt, exp } = signAppJwt(42, privateKey, 1_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(decode(header)).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    expect(decode(claims)).toEqual({
      iat: 999_940,
      exp: 1_000_540,
      iss: 42,
    });
    expect(exp).toBe(1_000_540);
    const valid = createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(publicKey, Buffer.from(signature ?? "", "base64url"));
    expect(valid).toBe(true);
  });
});

describe("github tokens", () => {
  it("resolves the installation by owner, falling back to users, and mints with copilot read", async () => {
    const { core, calls, id } = await setup(
      {
        "GET /users/me/installation": [
          200,
          {
            id: 7,
          },
        ],
        "POST /app/installations/7/access_tokens": tokenRoute(),
      },
      {
        owner: "me",
      },
    );
    const result = await core.github.token(ctx, "n", "w", id);
    expect(result).toEqual({
      ok: true,
      value: {
        token: "ghs_1",
        expiresAt: "2026-01-01T01:00:00Z",
      },
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /orgs/me/installation",
      "GET /users/me/installation",
      "POST /app/installations/7/access_tokens",
    ]);
    expect(calls[2]?.body).toEqual({
      permissions: {
        contents: "write",
        organization_copilot_requests: "read",
      },
    });
    expect(decode(calls[0]?.auth.slice(7).split(".")[1]).iss).toBe(42);
  });

  it("caches the JWT and installation, re-signing near expiry", async () => {
    const { core, calls, id, advance } = await setup(
      {
        "GET /orgs/acme/installation": [
          200,
          {
            id: 7,
          },
        ],
        "POST /app/installations/7/access_tokens": tokenRoute(),
      },
      {
        owner: "acme",
      },
    );
    await core.github.token(ctx, "n", "w", id);
    advance(60_000);
    await core.github.token(ctx, "n", "w", id);
    const mints = calls.filter((c) => c.method === "POST");
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    expect(mints[0]?.auth).toBe(mints[1]?.auth);
    advance(6 * 60_000);
    await core.github.token(ctx, "n", "w", id);
    const last = calls.filter((c) => c.method === "POST").at(-1);
    expect(last?.auth).not.toBe(mints[0]?.auth);
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(2);
  });

  it("does not cache a missing installation", async () => {
    const { core, calls, id } = await setup(
      {},
      {
        owner: "ghost",
      },
    );
    expect((await core.github.token(ctx, "n", "w", id)).ok).toBe(false);
    expect((await core.github.token(ctx, "n", "w", id)).ok).toBe(false);
    expect(calls).toHaveLength(4);
  });

  it("is NotFound without an app and Conflict for a message that isn't running", async () => {
    const { core } = await setup(
      {},
      {
        id: 7,
      },
    );
    const none = await core.github.token(ctx, "plain", "w", "m");
    expect(none.ok || none.error.kind).toBe("NotFound");
    const idle = await core.github.token(ctx, "n", "w", "nope");
    expect(idle.ok || idle.error.kind).toBe("Conflict");
  });

  it("revokes the message's tokens when it finishes", async () => {
    const { core, calls, id } = await setup(
      {
        "POST /app/installations/7/access_tokens": tokenRoute(),
        "DELETE /installation/token": [
          204,
        ],
      },
      {
        id: 7,
      },
    );
    await core.github.token(ctx, "n", "w", id);
    await core.messages.complete(ctx, "n", "w", id, {
      answer: "ok",
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      path: "/installation/token",
      auth: "Bearer ghs_1",
    });
  });
});
