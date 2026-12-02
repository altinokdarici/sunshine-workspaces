import type { CreateNamespace, Namespace } from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { err, ok, type Result } from "./result.js";
import type { Store } from "./store.js";

export type NamespacesDeps = {
  store: Store;
  now: () => Date;
};

export const createNamespaces = ({ store, now }: NamespacesDeps) => ({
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
    await store.namespaces.insert(namespace);
    return ok(namespace);
  },
});

export type Namespaces = ReturnType<typeof createNamespaces>;
