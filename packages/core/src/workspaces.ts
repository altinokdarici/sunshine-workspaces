import type { CreateWorkspace, Workspace } from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { durationMs } from "./duration.js";
import { err, ok, type Result } from "./result.js";
import type { Store } from "./store.js";

export type WorkspacesDeps = {
  store: Store;
  now: () => Date;
};

const defaults = { image: "default", ttl: "P14D" };

const expiresAt = (lastActiveAt: string, ttl: string) =>
  new Date(Date.parse(lastActiveAt) + durationMs(ttl)).toISOString();

export const createWorkspaces = ({ store, now }: WorkspacesDeps) => ({
  async create(
    _ctx: Ctx,
    namespace: string,
    key: string,
    input: CreateWorkspace,
  ): Promise<Result<Workspace>> {
    if (!(await store.namespaces.get(namespace))) {
      return err("NotFound", `Namespace '${namespace}' not found`);
    }
    if (await store.workspaces.get(namespace, key)) {
      return err("Conflict", `Workspace '${key}' already exists`);
    }
    const createdAt = now().toISOString();
    const ttl = input.ttl ?? defaults.ttl;
    const workspace: Workspace = {
      key,
      state: "ready",
      image: input.image ?? defaults.image,
      ttl,
      labels: input.labels ?? {},
      pendingMessages: 0,
      createdAt,
      lastActiveAt: createdAt,
      expiresAt: expiresAt(createdAt, ttl),
    };
    await store.workspaces.put(namespace, workspace);
    return ok(workspace);
  },

  async get(_ctx: Ctx, namespace: string, key: string): Promise<Result<Workspace>> {
    const workspace = await store.workspaces.get(namespace, key);
    return workspace ? ok(workspace) : err("NotFound", `Workspace '${key}' not found`);
  },
});
