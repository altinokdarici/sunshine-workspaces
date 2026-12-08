import type { BoxRuntime, BoxSettings } from "@workspaces/box";
import type {
  LifecycleEvent,
  LifecycleKind,
  LifecycleTrigger,
  Workspace,
} from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { durationMs } from "./duration.js";
import { newId } from "./ids.js";
import { DEFAULT_IDLE_TIMEOUT, type NamespaceDef } from "./namespaces.js";
import { notify, type Observer } from "./observer.js";
import { err, ok, type Result } from "./result.js";
import type { Store, StoredWorkspace } from "./store.js";

export type LifecycleDeps = {
  store: Store;
  now: () => Date;
  defs: ReadonlyMap<string, NamespaceDef>;
  runtimeFor: (box: BoxSettings) => BoxRuntime;
  /** How long a workspace may sit in hibernating or resuming before the reaper retries. */
  stuckAfterMs?: number;
  wire: (workspace: StoredWorkspace) => Workspace;
  observer?: Observer;
};

export type LifecycleReport = {
  hibernated: number;
  resumed: number;
  retried: number;
};

const expiresAt = (lastActiveAt: string, ttl: string) =>
  new Date(Date.parse(lastActiveAt) + durationMs(ttl)).toISOString();

/** Records activity now: bumps `lastActiveAt` (and `expiresAt`), changing the etag. */
export const touch = async (store: Store, now: () => Date, namespace: string, key: string) => {
  for (;;) {
    const current = await store.workspaces.get(namespace, key);
    if (!current) {
      return undefined;
    }
    const at = now().toISOString();
    const next: StoredWorkspace = {
      ...current.value,
      lastActiveAt: at,
      expiresAt: expiresAt(at, current.value.ttl),
    };
    if (await store.workspaces.update(namespace, next, current.etag)) {
      return next;
    }
  }
};

type RecordDeps = {
  store: Store;
  now: () => Date;
  observer?: Observer | undefined;
};

const lifecycleEvent = (
  end: Date,
  kind: LifecycleKind,
  trigger: LifecycleTrigger,
  startedAt: string | undefined,
  error?: unknown,
): LifecycleEvent => {
  const start = startedAt ?? end.toISOString();
  return {
    id: newId(end),
    kind,
    trigger,
    startedAt: start,
    finishedAt: end.toISOString(),
    durationMs: Math.max(0, end.getTime() - Date.parse(start)),
    ok: error === undefined,
    ...(error === undefined
      ? {}
      : {
          error: (error as Error).message ?? String(error),
        }),
  };
};

const announce = (
  observer: Observer | undefined,
  namespace: string,
  key: string,
  event: LifecycleEvent,
) =>
  notify(() =>
    observer?.lifecycleRecorded?.({
      namespace,
      key,
      event,
    }),
  );

/** Appends a finished box operation to the workspace's lifecycle log. */
export const recordLifecycle = async (
  { store, now, observer }: RecordDeps,
  namespace: string,
  key: string,
  kind: LifecycleKind,
  trigger: LifecycleTrigger,
  startedAt: string | undefined,
  error?: unknown,
) => {
  const event = lifecycleEvent(now(), kind, trigger, startedAt, error);
  await store.lifecycle.append(namespace, key, event);
  announce(observer, namespace, key, event);
};

/**
 * Reports a box delete to the observer only: deleting a workspace also
 * deletes its lifecycle log, so there is nothing to append to.
 */
export const reportDelete = (
  { now, observer }: Omit<RecordDeps, "store">,
  namespace: string,
  key: string,
  trigger: LifecycleTrigger,
  startedAt: string,
  error?: unknown,
) => announce(observer, namespace, key, lifecycleEvent(now(), "delete", trigger, startedAt, error));

/**
 * Hibernate and resume: ready → hibernating → hibernated → resuming → ready.
 * Every transition is an etag CAS on the workspace record, so it is safe with
 * many service processes; the slow box call runs between two transitions.
 */
export const createLifecycle = ({
  store,
  now,
  defs,
  runtimeFor,
  stuckAfterMs = 5 * 60_000,
  wire,
  observer,
}: LifecycleDeps) => {
  const inflight = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>) => {
    inflight.add(p);
    void p.finally(() => inflight.delete(p)).catch(() => undefined);
    return p;
  };

  const runtimeOf = (namespace: string, w: StoredWorkspace) => {
    const box = w.box ?? defs.get(namespace)?.box;
    if (!box) {
      throw new Error(`No box settings for workspace '${w.key}'`);
    }
    return runtimeFor(box);
  };

  const canHibernate = (namespace: string, w: StoredWorkspace) =>
    runtimeOf(namespace, w).capabilities.snapshot !== "none";

  const messagesIn = async (namespace: string, key: string, ...statuses: string[]) =>
    (await store.messages.list(namespace, key)).some((m) => statuses.includes(m.value.status));

  /** Applies `change` once `guard` holds on a fresh read; retries on etag conflicts. */
  const transition = async (
    namespace: string,
    key: string,
    guard: (w: StoredWorkspace) => boolean | Promise<boolean>,
    change: (w: StoredWorkspace) => StoredWorkspace,
  ): Promise<StoredWorkspace | undefined> => {
    for (;;) {
      const current = await store.workspaces.get(namespace, key);
      if (!current || !(await guard(current.value))) {
        return undefined;
      }
      const next = change(current.value);
      if (await store.workspaces.update(namespace, next, current.etag)) {
        return next;
      }
    }
  };

  const enter = (state: Workspace["state"]) => (w: StoredWorkspace) => {
    const { error: _e, ...rest } = w;
    return {
      ...rest,
      state,
      stateSince: now().toISOString(),
    };
  };

  const fail =
    (state: Workspace["state"], title: string, e: unknown) =>
    (w: StoredWorkspace): StoredWorkspace => ({
      ...w,
      state,
      stateSince: now().toISOString(),
      error: {
        title,
        detail: (e as Error).message,
      },
    });

  /** Records a finished box operation that started when `w` entered its state. */
  const record = (
    namespace: string,
    w: StoredWorkspace,
    kind: LifecycleKind,
    trigger: LifecycleTrigger,
    error?: unknown,
  ) =>
    recordLifecycle(
      {
        store,
        now,
        observer,
      },
      namespace,
      w.key,
      kind,
      trigger,
      w.stateSince,
      error,
    );

  const finishHibernate = async (
    namespace: string,
    w: StoredWorkspace,
    trigger: LifecycleTrigger,
  ) => {
    let ref: string;
    try {
      ref = await runtimeOf(namespace, w).hibernate(w.boxRef);
    } catch (e) {
      if (
        await transition(
          namespace,
          w.key,
          (c) => c.state === "hibernating",
          fail("ready", "Hibernate failed", e),
        )
      ) {
        await record(namespace, w, "hibernate", trigger, e);
      }
      return;
    }
    const done = await transition(
      namespace,
      w.key,
      (c) => c.state === "hibernating",
      (c) => ({
        ...enter("hibernated")(c),
        boxRef: ref,
      }),
    );
    if (!done) {
      // Deleted meanwhile: don't leak the snapshot.
      await runtimeOf(namespace, w)
        .destroy(ref)
        .catch(() => undefined);
      return;
    }
    await record(namespace, w, "hibernate", trigger);
    // A message that arrived while hibernating wakes it straight back up.
    if (await messagesIn(namespace, w.key, "queued")) {
      await startResume(namespace, w.key, "message");
    }
  };

  const finishResume = async (namespace: string, w: StoredWorkspace, trigger: LifecycleTrigger) => {
    let ref: string;
    try {
      ref = await runtimeOf(namespace, w).resume(w.boxRef);
    } catch (e) {
      if (
        await transition(
          namespace,
          w.key,
          (c) => c.state === "resuming",
          fail("hibernated", "Resume failed", e),
        )
      ) {
        await record(namespace, w, "resume", trigger, e);
      }
      return;
    }
    const at = now().toISOString();
    const done = await transition(
      namespace,
      w.key,
      (c) => c.state === "resuming",
      (c) => ({
        ...enter("ready")(c),
        boxRef: ref,
        // Waking counts as activity, so the reaper doesn't hibernate it right away.
        lastActiveAt: at,
        expiresAt: expiresAt(at, c.ttl),
      }),
    );
    if (!done) {
      await runtimeOf(namespace, w)
        .destroy(ref)
        .catch(() => undefined);
      return;
    }
    await record(namespace, w, "resume", trigger);
  };

  /** ready → hibernating if no message is queued or running (and idle since `idleBefore`). */
  const startHibernate = async (
    namespace: string,
    key: string,
    trigger: LifecycleTrigger,
    idleBefore?: number,
  ) => {
    const w = await transition(
      namespace,
      key,
      async (c) =>
        c.state === "ready" &&
        (idleBefore === undefined || Date.parse(c.lastActiveAt) <= idleBefore) &&
        // Sending a message touches the record, so this check and the CAS below are atomic.
        !(await messagesIn(namespace, key, "queued", "running")),
      enter("hibernating"),
    );
    return w
      ? {
          workspace: w,
          done: track(finishHibernate(namespace, w, trigger)),
        }
      : undefined;
  };

  /** hibernated → resuming. */
  const startResume = async (namespace: string, key: string, trigger: LifecycleTrigger) => {
    const w = await transition(namespace, key, (c) => c.state === "hibernated", enter("resuming"));
    return w
      ? {
          workspace: w,
          done: track(finishResume(namespace, w, trigger)),
        }
      : undefined;
  };

  /** Restarts a transition whose owner died (stuck past `stuckAfterMs`). */
  const retryStuck = async (namespace: string, w: StoredWorkspace) => {
    const since = w.stateSince;
    const again = await transition(
      namespace,
      w.key,
      (c) => c.state === w.state && c.stateSince === since,
      (c) => ({
        ...c,
        stateSince: now().toISOString(),
      }),
    );
    if (!again) {
      return false;
    }
    await track(
      again.state === "hibernating"
        ? finishHibernate(namespace, again, "retry")
        : finishResume(namespace, again, "retry"),
    );
    return true;
  };

  const idleMsOf = (def: NamespaceDef) => {
    const timeout = def.idleTimeout === undefined ? DEFAULT_IDLE_TIMEOUT : def.idleTimeout;
    return timeout === null ? 0 : durationMs(timeout);
  };

  return {
    async hibernate(_ctx: Ctx, namespace: string, key: string): Promise<Result<Workspace>> {
      const current = await store.workspaces.get(namespace, key);
      if (!current) {
        return err("NotFound", `Workspace '${key}' not found`);
      }
      const state = current.value.state;
      if (state === "hibernating" || state === "hibernated") {
        return ok(wire(current.value));
      }
      if (state !== "ready") {
        return err("Conflict", `Workspace '${key}' is ${state}`);
      }
      if (!canHibernate(namespace, current.value)) {
        return err("Conflict", `Workspace '${key}' runs on a box that can't hibernate`);
      }
      const started = await startHibernate(namespace, key, "api");
      return started
        ? ok(wire(started.workspace))
        : err("Conflict", `Workspace '${key}' has a queued or running message`);
    },

    async resume(_ctx: Ctx, namespace: string, key: string): Promise<Result<Workspace>> {
      const current = await store.workspaces.get(namespace, key);
      if (!current) {
        return err("NotFound", `Workspace '${key}' not found`);
      }
      const state = current.value.state;
      if (state === "resuming" || state === "ready") {
        return ok(wire(current.value));
      }
      if (state !== "hibernated") {
        return err("Conflict", `Workspace '${key}' is ${state}`);
      }
      const started = await startResume(namespace, key, "api");
      return started
        ? ok(wire(started.workspace))
        : err("Conflict", `Workspace '${key}' changed state; retry`);
    },

    /** A message was queued: resume the box in the background if it is hibernated. */
    wake(namespace: string, key: string) {
      void track(startResume(namespace, key, "message")).catch(() => undefined);
    },

    /** Resolves once every transition started so far has finished. */
    async settle() {
      while (inflight.size) {
        await Promise.allSettled([
          ...inflight,
        ]);
      }
    },

    /**
     * One reaper pass: hibernates idle ready workspaces, resumes hibernated
     * ones with queued messages and retries stuck transitions.
     */
    async sweep(_ctx: Ctx, namespaces: Iterable<string>): Promise<Result<LifecycleReport>> {
      const report: LifecycleReport = {
        hibernated: 0,
        resumed: 0,
        retried: 0,
      };
      const at = now().getTime();
      for (const namespace of namespaces) {
        const def = defs.get(namespace);
        if (!def) {
          continue;
        }
        const idleMs = idleMsOf(def);
        let after: string | undefined;
        for (;;) {
          const page = await store.workspaces.list(namespace, {
            after,
            limit: 100,
          });
          for (const w of page) {
            if (w.state === "ready" && idleMs > 0 && Date.parse(w.lastActiveAt) + idleMs <= at) {
              if (!canHibernate(namespace, w)) {
                continue;
              }
              const started = await startHibernate(namespace, w.key, "idle", at - idleMs);
              if (started) {
                await started.done;
                report.hibernated++;
              }
            } else if (w.state === "hibernated" && (await messagesIn(namespace, w.key, "queued"))) {
              const started = await startResume(namespace, w.key, "message");
              if (started) {
                await started.done;
                report.resumed++;
              }
            } else if (
              (w.state === "hibernating" || w.state === "resuming") &&
              Date.parse(w.stateSince ?? w.lastActiveAt) + stuckAfterMs <= at
            ) {
              if (await retryStuck(namespace, w)) {
                report.retried++;
              }
            }
          }
          after = page.at(-1)?.key;
          if (page.length < 100) {
            break;
          }
        }
      }
      return ok(report);
    },
  };
};

export type Lifecycle = ReturnType<typeof createLifecycle>;
