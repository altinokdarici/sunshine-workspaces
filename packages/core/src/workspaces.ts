import type { BoxRuntime } from "@workspaces/box";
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
import type { Store, StoredWorkspace } from "./store.js";

export type WorkspacesDeps = {
  store: Store;
  now: () => Date;
  box: BoxRuntime;
};

const defaults = {
  image: "default",
  ttl: "P14D",
};

const wire = ({ boxRef: _b, ...rest }: StoredWorkspace): Workspace => rest;

const summary = ({
  image: _i,
  ttl: _t,
  error: _e,
  boxRef: _b,
  ...rest
}: StoredWorkspace): WorkspaceSummary => rest;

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

export const createWorkspaces = ({ store, now, box }: WorkspacesDeps) => ({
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
    let boxRef: string;
    try {
      boxRef = await box.create({
        namespace,
        key,
        image: workspace.image,
      });
    } catch (e) {
      return err("Unavailable", `Box could not be created: ${(e as Error).message}`);
    }
    if (
      !(await store.workspaces.create(namespace, {
        ...workspace,
        boxRef,
      }))
    ) {
      await box.destroy(boxRef).catch(() => undefined);
      return err("Conflict", `Workspace '${key}' already exists`);
    }
    return ok(workspace);
  },

  async get(_ctx: Ctx, namespace: string, key: string): Promise<Result<Workspace>> {
    const workspace = await store.workspaces.get(namespace, key);
    return workspace ? ok(wire(workspace.value)) : err("NotFound", `Workspace '${key}' not found`);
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
    const ttl = input.ttl ?? existing.value.ttl;
    const workspace: StoredWorkspace = {
      ...existing.value,
      ttl,
      labels: input.labels ?? {},
      expiresAt: expiresAt(existing.value.lastActiveAt, ttl),
    };
    if (!(await store.workspaces.update(namespace, workspace, existing.etag))) {
      return err("Conflict", `Workspace '${key}' was modified concurrently`);
    }
    return ok(wire(workspace));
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
    const existing = await store.workspaces.get(namespace, key);
    if (!existing) {
      return err("NotFound", `Workspace '${key}' not found`);
    }
    try {
      await box.destroy(existing.value.boxRef);
    } catch (e) {
      return err("Unavailable", `Box could not be destroyed: ${(e as Error).message}`);
    }
    await store.workspaces.delete(namespace, key, existing.etag);
    return ok({
      key,
      state: "deleting",
    });
  },
});
