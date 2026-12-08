import type { BoxRuntime, BoxSettings } from "@workspaces/box";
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
import { recordLifecycle } from "./lifecycle.js";
import { newBoxToken } from "./messages.js";
import type { NamespaceDef } from "./namespaces.js";
import type { Observer } from "./observer.js";
import { err, ok, type Result } from "./result.js";
import type { Store, StoredWorkspace } from "./store.js";

export type WorkspacesDeps = {
  store: Store;
  now: () => Date;
  defs: ReadonlyMap<string, NamespaceDef>;
  /** The runtime that creates and destroys boxes with these settings. */
  runtimeFor: (box: BoxSettings) => BoxRuntime;
  /** Extra env for every box (e.g. `WORKSPACES_URL`). */
  boxEnv: Record<string, string>;
  observer?: Observer;
};

export const wire = ({
  boxRef: _b,
  box: _x,
  tokenHash: _h,
  stateSince: _s,
  ...rest
}: StoredWorkspace): Workspace => rest;

const summary = ({
  image: _i,
  ttl: _t,
  error: _e,
  boxRef: _b,
  box: _x,
  tokenHash: _h,
  stateSince: _s,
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

export const createWorkspaces = ({
  store,
  now,
  defs,
  runtimeFor,
  boxEnv,
  observer,
}: WorkspacesDeps) => ({
  async create(
    _ctx: Ctx,
    namespace: string,
    key: string,
    input: CreateWorkspace,
  ): Promise<Result<Workspace>> {
    const def = defs.get(namespace);
    if (!def) {
      return err("NotFound", `Namespace '${namespace}' not found`);
    }
    if (await store.workspaces.get(namespace, key)) {
      return err("Conflict", `Workspace '${key}' already exists`);
    }
    const createdAt = now().toISOString();
    const ttl = input.ttl ?? def.defaultTtl;
    const workspace: Workspace = {
      key,
      state: "ready",
      image: def.box.image,
      ttl,
      labels: input.labels ?? {},
      pendingMessages: 0,
      createdAt,
      lastActiveAt: createdAt,
      expiresAt: expiresAt(createdAt, ttl),
    };
    const box = def.box;
    const { token, hash } = newBoxToken();
    let runtime: BoxRuntime;
    let boxRef: string;
    try {
      runtime = runtimeFor(box);
      boxRef = await runtime.create({
        namespace,
        key,
        image: workspace.image,
        env: {
          ...boxEnv,
          WORKSPACES_TOKEN: token,
          WORKSPACES_WORKSPACE: `${namespace}/${key}`,
        },
      });
    } catch (e) {
      return err("Unavailable", `Box could not be created: ${(e as Error).message}`);
    }
    if (
      !(await store.workspaces.create(namespace, {
        ...workspace,
        boxRef,
        box,
        tokenHash: hash,
      }))
    ) {
      await runtime.destroy(boxRef).catch(() => undefined);
      return err("Conflict", `Workspace '${key}' already exists`);
    }
    await recordLifecycle(
      {
        store,
        now,
        observer,
      },
      namespace,
      key,
      "create",
      "api",
      createdAt,
    );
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
    if (!defs.has(namespace)) {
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

  async delete(_ctx: Ctx, namespace: string, key: string): Promise<Result<void>> {
    const existing = await store.workspaces.get(namespace, key);
    if (!existing) {
      return err("NotFound", `Workspace '${key}' not found`);
    }
    const box = existing.value.box ?? defs.get(namespace)?.box;
    if (!box) {
      return err("Unavailable", `No box settings for workspace '${key}'`);
    }
    try {
      await runtimeFor(box).destroy(existing.value.boxRef);
    } catch (e) {
      return err("Unavailable", `Box could not be destroyed: ${(e as Error).message}`);
    }
    await store.messages.deleteAll(namespace, key);
    await store.session.deleteAll(namespace, key);
    await store.lifecycle.deleteAll(namespace, key);
    await store.workspaces.delete(namespace, key, existing.etag);
    return ok(undefined);
  },
});
