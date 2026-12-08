import type { Ctx } from "./ctx.js";
import type { createMessages } from "./messages.js";
import { ok, type Result } from "./result.js";

export type ReaperDeps = {
  messages: ReturnType<typeof createMessages>;
  namespaces: () => Iterable<string>;
};

export type SweepReport = {
  lost: number;
};

/** Periodic housekeeping. Every task is safe to run from many processes at once (etag CAS). */
export const createReaper = ({ messages, namespaces }: ReaperDeps) => {
  const sweepLostMessages = (ctx: Ctx) => messages.sweepLost(ctx, namespaces());

  return {
    sweepLostMessages,

    /** One pass of every task. */
    async sweep(ctx: Ctx): Promise<Result<SweepReport>> {
      const lost = await sweepLostMessages(ctx);
      return ok({
        lost: lost.ok ? lost.value : 0,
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
        if (result.ok && result.value.lost) {
          log?.(`reaper: failed ${result.value.lost} lost message(s)`);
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
