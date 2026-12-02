import type {
  CreateNamespace,
  ListQuery,
  Namespace,
  NamespaceList,
  UpdateNamespace,
} from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { err, ok, type Result } from "./result.js";
import type { Store } from "./store.js";

export type NamespacesDeps = {
  store: Store;
  now: () => Date;
};

export const createNamespaces = ({ store, now }: NamespacesDeps) => {
  const withCount = async (namespace: Namespace): Promise<Namespace> => ({
    ...namespace,
    workspaceCount: await store.workspaces.count(namespace.name),
  });

  return {
    async create(_ctx: Ctx, name: string, input: CreateNamespace): Promise<Result<Namespace>> {
      if (await store.namespaces.get(name)) {
        return err("Conflict", `Namespace '${name}' already exists`);
      }
      const namespace: Namespace = {
        name,
        labels: input.labels ?? {},
        workspaceCount: 0,
        createdAt: now().toISOString(),
      };
      await store.namespaces.put(namespace);
      return ok(namespace);
    },

    async update(_ctx: Ctx, name: string, input: UpdateNamespace): Promise<Result<Namespace>> {
      const existing = await store.namespaces.get(name);
      if (!existing) {
        return err("NotFound", `Namespace '${name}' not found`);
      }
      const namespace: Namespace = {
        ...existing,
        labels: input.labels ?? {},
      };
      await store.namespaces.put(namespace);
      return ok(await withCount(namespace));
    },

    async get(_ctx: Ctx, name: string): Promise<Result<Namespace>> {
      const namespace = await store.namespaces.get(name);
      return namespace
        ? ok(await withCount(namespace))
        : err("NotFound", `Namespace '${name}' not found`);
    },

    async list(_ctx: Ctx, { cursor, limit }: ListQuery): Promise<Result<NamespaceList>> {
      const page = await store.namespaces.list({
        after: cursor,
        limit: limit + 1,
      });
      const items = await Promise.all(page.slice(0, limit).map(withCount));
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

    async delete(_ctx: Ctx, name: string): Promise<Result<void>> {
      if (!(await store.namespaces.get(name))) {
        return err("NotFound", `Namespace '${name}' not found`);
      }
      if ((await store.workspaces.count(name)) > 0) {
        return err("Conflict", `Namespace '${name}' still has workspaces`);
      }
      await store.namespaces.delete(name);
      return ok(undefined);
    },
  };
};
