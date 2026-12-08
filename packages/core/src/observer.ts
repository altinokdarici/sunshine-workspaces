import type { LifecycleEvent, Message } from "@workspaces/contract";
import type { SessionEvent } from "./usage.js";

/**
 * Optional hooks called after a record is stored, e.g. to export telemetry.
 * They must not throw or block; core ignores their errors.
 */
export type Observer = {
  /** A message reached `done` or `failed`; `events` are its session events. */
  messageFinished?: (info: {
    namespace: string;
    key: string;
    message: Message;
    events: SessionEvent[];
  }) => void;
  /** A box operation finished and was appended to the lifecycle log. */
  lifecycleRecorded?: (info: { namespace: string; key: string; event: LifecycleEvent }) => void;
};

/** Calls `fn`, swallowing errors so telemetry can never break the service. */
export const notify = (fn: () => void) => {
  try {
    fn();
  } catch {
    // Observers are best effort.
  }
};
