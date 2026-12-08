import type { Ctx } from "./ctx.js";
import type { Lifecycle } from "./lifecycle.js";
import type { createMessages } from "./messages.js";
import { ok, type Result } from "./result.js";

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
 * Runs `reaper.sweep` now and then every `intervalMs` until `stop()`, which
 * resolves once any sweep in flight has finished.
 */
export const startReaperLoop = (reaper: Reaper, { intervalMs, log }: ReaperLoopOptions) => {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();

  const tick = () => {
    running = (async () => {
      try {
        const result = await reaper.sweep({
          requestId: "reaper",
        });
        if (result.ok) {
          const { lost, hibernated, resumed, retried } = result.value;
          if (lost || hibernated || resumed || retried) {
            log?.(
              `reaper: lost ${lost} message(s); hibernated ${hibernated}, resumed ${resumed}, retried ${retried} workspace(s)`,
            );
          }
        }
      } catch (e) {
        log?.(`reaper: sweep failed: ${(e as Error).message}`);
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
