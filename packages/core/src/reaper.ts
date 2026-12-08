import type { Ctx } from "./ctx.js";
import type { Lifecycle } from "./lifecycle.js";
import type { createMessages } from "./messages.js";
import { ok, type Result } from "./result.js";
import type { createWorkspaces } from "./workspaces.js";

type Workspaces = ReturnType<typeof createWorkspaces>;

export type ReaperDeps = {
  messages: ReturnType<typeof createMessages>;
  lifecycle: Lifecycle;
  namespaces: () => Iterable<string>;
};

export type SweepReport = {
  lost: number;
  hibernated: number;
  resumed: number;
  retried: number;
};

/** Periodic housekeeping. Every task is safe to run from many processes at once (etag CAS). */
export const createReaper = ({ messages, lifecycle, namespaces }: ReaperDeps) => {
  const sweepLostMessages = (ctx: Ctx) => messages.sweepLost(ctx, namespaces());

  return {
    sweepLostMessages,

    /** One pass of every task. */
    async sweep(ctx: Ctx): Promise<Result<SweepReport>> {
      const lost = await sweepLostMessages(ctx);
      const boxes = await lifecycle.sweep(ctx, namespaces());
      return ok({
        lost: lost.ok ? lost.value : 0,
        ...(boxes.ok
          ? boxes.value
          : {
              hibernated: 0,
              resumed: 0,
              retried: 0,
            }),
      });
    },
  };
};

export type Reaper = ReturnType<typeof createReaper>;

export type ReaperLoopOptions = {
  intervalMs: number;
  log?: (line: string) => void;
};

/**
 * Runs `task` now and then `intervalMs` after each run finishes, so runs never
 * overlap, until `stop()`, which resolves once a run in flight has finished.
 */
const startLoop = (
  name: string,
  task: () => Promise<void>,
  { intervalMs, log }: ReaperLoopOptions,
) => {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();

  const tick = () => {
    running = (async () => {
      try {
        await task();
      } catch (e) {
        log?.(`${name}: sweep failed: ${(e as Error).message}`);
      }
      if (!stopped) {
        timer = setTimeout(tick, intervalMs);
      }
    })();
  };
  tick();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
};

/** Runs `reaper.sweep` now and then every `intervalMs` until `stop()`. */
export const startReaperLoop = (reaper: Reaper, options: ReaperLoopOptions) =>
  startLoop(
    "reaper",
    async () => {
      const result = await reaper.sweep({
        requestId: "reaper",
      });
      if (result.ok) {
        const { lost, hibernated, resumed, retried } = result.value;
        if (lost || hibernated || resumed || retried) {
          options.log?.(
            `reaper: lost ${lost} message(s); hibernated ${hibernated}, resumed ${resumed}, retried ${retried} workspace(s)`,
          );
        }
      }
    },
    options,
  );

/**
 * Deletes expired workspaces now and then every `intervalMs` until `stop()`,
 * logging each deletion.
 */
export const startExpiryLoop = (
  workspaces: Pick<Workspaces, "sweepExpired">,
  options: ReaperLoopOptions,
) =>
  startLoop(
    "expiry",
    async () => {
      const result = await workspaces.sweepExpired({
        requestId: "expiry",
      });
      if (!result.ok) {
        return;
      }
      for (const { namespace, key, expiresAt } of result.value.deleted) {
        options.log?.(`expiry: deleted workspace ${namespace}/${key} (expired ${expiresAt})`);
      }
      const { skipped, failed } = result.value;
      if (skipped || failed) {
        options.log?.(
          `expiry: ${skipped} expired workspace(s) busy, ${failed} failed to delete; retrying next pass`,
        );
      }
    },
    options,
  );
