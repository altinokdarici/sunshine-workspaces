import type {
  CreateWorkspace,
  UpdateWorkspace,
  Workspace,
  WorkspaceList,
  WorkspaceListQuery,
  WorkspaceSummary,
} from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { durationMs } from "./duration.js";
import { err, ok, type Result } from "./result.js";
import type { Store } from "./store.js";

export type WorkspacesDeps = {
  store: Store;
  now: () => Date;
};

const defaults = {
  image: "default",
  ttl: "P14D",
};

const summary = ({ image: _i, ttl: _t, error: _e, ...rest }: Workspace): WorkspaceSummary => rest;

const parseLabels = (pairs: string[] = []) =>
  Object.fromEntries(
    pairs.map((pair) => {
      const i = pair.indexOf("=");
      return [
        pair.slice(0, i),
        pair.slice(i + 1),
      ];
    }),
  );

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

  async list(
    _ctx: Ctx,
    namespace: string,
    { state, prefix, label, cursor, limit }: WorkspaceListQuery,
  ): Promise<Result<WorkspaceList>> {
    if (!(await store.namespaces.get(namespace))) {
      return err("NotFound", `Namespace '${namespace}' not found`);
    }
    const page = await store.workspaces.list(namespace, {
      after: cursor,
      limit: limit + 1,
      state,
      prefix,
      labels: parseLabels(label),
    });
    const items = page.slice(0, limit).map(summary);
    const last = items.at(-1);
    return ok(
      page.length > limit && last
        ? {
            items,
            nextCursor: last.key,
          }
        : {
            items,
          },
    );
  },

  async update(
    _ctx: Ctx,
    namespace: string,
    key: string,
    input: UpdateWorkspace,
  ): Promise<Result<Workspace>> {
    const existing = await store.workspaces.get(namespace, key);
    if (!existing) {
      return err("NotFound", `Workspace '${key}' not found`);
    }
    const ttl = input.ttl ?? existing.ttl;
    const workspace: Workspace = {
      ...existing,
      ttl,
      labels: input.labels ?? {},
      expiresAt: expiresAt(existing.lastActiveAt, ttl),
    };
    await store.workspaces.put(namespace, workspace);
    return ok(workspace);
  },

  async delete(
    _ctx: Ctx,
    namespace: string,
    key: string,
  ): Promise<
    Result<{
      key: string;
      state: "deleting";
    }>
  > {
    if (!(await store.workspaces.get(namespace, key))) {
      return err("NotFound", `Workspace '${key}' not found`);
    }
    await store.workspaces.delete(namespace, key);
    return ok({
      key,
      state: "deleting",
    });
  },
});
