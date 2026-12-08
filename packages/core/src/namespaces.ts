import type { BoxSettings } from "@workspaces/box";
import type { Labels, ListQuery, Namespace, NamespaceList } from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import type { GithubAppDef } from "./github.js";
import { err, ok, type Result } from "./result.js";
import type { Store } from "./store.js";

/** A namespace as declared in config. */
export type NamespaceDef = {
  name: string;
  labels: Labels;
  /** ISO 8601 duration; workspaces created without a ttl get this one. */
  defaultTtl: string;
  /** ISO 8601 duration a ready workspace may idle before it hibernates (default PT15M); null never. */
  idleTimeout?: string | null;
  box: BoxSettings;
  /** How boxes authenticate Copilot; without it they use the server's COPILOT_GITHUB_TOKEN. */
  copilot?: {
    githubApp?: GithubAppDef;
  };
};

export const DEFAULT_IDLE_TIMEOUT = "PT15M";

export type NamespacesDeps = {
  store: Store;
  defs: ReadonlyMap<string, NamespaceDef>;
};

export const createNamespaces = ({ store, defs }: NamespacesDeps) => {
  const sorted = [
    ...defs.values(),
  ].sort((a, b) => (a.name < b.name ? -1 : 1));

  const view = async ({
    name,
    labels,
    defaultTtl,
    idleTimeout,
    box,
    copilot,
  }: NamespaceDef): Promise<Namespace> => ({
    name,
    labels,
    defaultTtl,
    idleTimeout: idleTimeout === undefined ? DEFAULT_IDLE_TIMEOUT : idleTimeout,
    box: {
      type: box.type,
      image: box.image,
    },
    githubApp: Boolean(copilot?.githubApp),
    workspaceCount: await store.workspaces.count(name),
  });

  return {
    async get(_ctx: Ctx, name: string): Promise<Result<Namespace>> {
      const def = defs.get(name);
      return def ? ok(await view(def)) : err("NotFound", `Namespace '${name}' not found`);
    },

    async list(_ctx: Ctx, { cursor, limit }: ListQuery): Promise<Result<NamespaceList>> {
      const page = sorted.filter((d) => cursor === undefined || d.name > cursor);
      const items = await Promise.all(page.slice(0, limit).map(view));
      const last = items.at(-1);
      return ok(
        page.length > limit && last
          ? {
              items,
              nextCursor: last.name,
            }
          : {
              items,
            },
      );
    },
  };
};
