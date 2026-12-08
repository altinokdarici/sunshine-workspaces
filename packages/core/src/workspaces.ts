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
import { recordLifecycle, reportDelete } from "./lifecycle.js";
import { newBoxToken } from "./messages.js";
import type { NamespaceDef } from "./namespaces.js";
import type { Observer } from "./observer.js";
import { err, ok, type Result } from "./result.js";
import type { Store, StoredWorkspace, Versioned } from "./store.js";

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

/** One expired workspace the sweep deleted. */
type ExpiredWorkspace = {
  namespace: string;
  key: string;
  expiresAt: string;
};

export type ExpirySweepReport = {
  deleted: ExpiredWorkspace[];
  /** Expired but busy (a queued or running message, or a box transition); retried next pass. */
  skipped: number;
  /** Expired, but the box could not be destroyed; the record is kept and retried next pass. */
  failed: number;
};

/** States the sweep may delete from; others are mid-transition and wait for the next pass. */
const SWEEPABLE = new Set<Workspace["state"]>([
  "ready",
  "hibernated",
  "failed",
]);
/** A delete stuck this long (e.g. the process died mid-delete) is picked up again. */
const STUCK_DELETE_MS = 5 * 60_000;
/** Bounds one pass per namespace; the rest wait for the next pass. */
const MAX_PER_PASS = 1000;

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
}: WorkspacesDeps) => {
  /**
   * The delete path: destroys the box (and its snapshots), then the
   * workspace's messages (applying their totals), session log, lifecycle log
   * and record (updating the state counter and expiry index).
   */
  const remove = async (
    namespace: string,
    existing: StoredWorkspace,
    trigger: "api" | "expiry",
  ): Promise<Result<void>> => {
    const startedAt = now().toISOString();
    const box = existing.box ?? defs.get(namespace)?.box;
    if (!box) {
      return err("Unavailable", `No box settings for workspace '${existing.key}'`);
    }
    try {
      await runtimeFor(box).destroy(existing.boxRef);
    } catch (e) {
      reportDelete(
        {
          now,
          observer,
        },
        namespace,
        existing.key,
        trigger,
        startedAt,
        e,
      );
      return err("Unavailable", `Box could not be destroyed: ${(e as Error).message}`);
    }
    await store.messages.deleteAll(namespace, existing.key);
    await store.session.deleteAll(namespace, existing.key);
    await store.lifecycle.deleteAll(namespace, existing.key);
    // The box is gone, so the record goes too, even if it changed meanwhile (e.g. a touch).
    for (;;) {
      const current = await store.workspaces.get(namespace, existing.key);
      if (!current || (await store.workspaces.delete(namespace, existing.key, current.etag))) {
        break;
      }
    }
    reportDelete(
      {
        now,
        observer,
      },
      namespace,
      existing.key,
      trigger,
      startedAt,
    );
    return ok(undefined);
  };

  /** Claims an expired, idle workspace for deletion by moving it to `deleting` (etag CAS). */
  const claimExpired = async (
    namespace: string,
    current: Versioned<StoredWorkspace>,
    at: string,
  ): Promise<StoredWorkspace | "busy" | "gone"> => {
    const w = current.value;
    if (w.expiresAt > at) {
      return "gone";
    }
    const stuckDelete =
      w.state === "deleting" &&
      Date.parse(w.stateSince ?? w.lastActiveAt) + STUCK_DELETE_MS <= Date.parse(at);
    if (!(SWEEPABLE.has(w.state) || stuckDelete)) {
      return "busy";
    }
    const messages = await store.messages.list(namespace, w.key);
    if (messages.some((m) => m.value.status === "queued" || m.value.status === "running")) {
      return "busy";
    }
    const claimed: StoredWorkspace = {
      ...w,
      state: "deleting",
      stateSince: at,
    };
    // A concurrent write (a message, a touch, another sweeper) wins; retried next pass.
    return (await store.workspaces.update(namespace, claimed, current.etag)) ? claimed : "busy";
  };

  let sweeping: Promise<Result<ExpirySweepReport>> | undefined;

  const sweep = async (namespaces: Iterable<string>): Promise<Result<ExpirySweepReport>> => {
    const report: ExpirySweepReport = {
      deleted: [],
      skipped: 0,
      failed: 0,
    };
    const at = now().toISOString();
    for (const namespace of namespaces) {
      // Only index rows already due are read; every one of them is acted on.
      const rows = await store.workspaces.expired(namespace, at, MAX_PER_PASS);
      for (const row of rows) {
        const current = await store.workspaces.get(namespace, row.key);
        if (!current || current.value.expiresAt !== row.expiresAt) {
          await store.workspaces.dropExpiry(namespace, row);
          continue;
        }
        const claimed = await claimExpired(namespace, current, at);
        if (claimed === "gone") {
          continue;
        }
        if (claimed === "busy") {
          report.skipped++;
          continue;
        }
        const removed = await remove(namespace, claimed, "expiry");
        if (removed.ok) {
          report.deleted.push({
            namespace,
            key: row.key,
            expiresAt: row.expiresAt,
          });
          continue;
        }
        report.failed++;
        // Back to where it was, keeping the record, so the next pass retries.
        for (;;) {
          const latest = await store.workspaces.get(namespace, row.key);
          if (latest?.value.state !== "deleting") {
            break;
          }
          const restored: StoredWorkspace = {
            ...latest.value,
            state: current.value.state === "deleting" ? "ready" : current.value.state,
            stateSince: now().toISOString(),
            error: {
              title: "Expiry delete failed",
              detail: removed.error.message,
            },
          };
          if (await store.workspaces.update(namespace, restored, latest.etag)) {
            break;
          }
        }
      }
    }
    return ok(report);
  };

  return {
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
      return workspace
        ? ok(wire(workspace.value))
        : err("NotFound", `Workspace '${key}' not found`);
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
      return remove(namespace, existing.value, "api");
    },

    /**
     * Deletes workspaces whose `expiresAt` has passed, oldest first, via the
     * expiry index. Workspaces with a queued or running message, or mid box
     * transition, are skipped and retried next pass. Calls made while a sweep
     * is in flight share it.
     */
    sweepExpired(_ctx: Ctx): Promise<Result<ExpirySweepReport>> {
      sweeping ??= sweep(defs.keys()).finally(() => {
        sweeping = undefined;
      });
      return sweeping;
    },

    /** Indexes workspaces stored before the expiry index existed; idempotent. */
    async backfillExpiry(_ctx: Ctx): Promise<Result<void>> {
      for (const namespace of defs.keys()) {
        await store.workspaces.backfillExpiry(namespace);
      }
      return ok(undefined);
    },
  };
};
