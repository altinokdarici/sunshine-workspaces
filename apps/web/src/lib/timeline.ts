import type { LifecycleEvent, TimelineSegment } from "@workspaces/contract";

/** Log-scaled widths so seconds of work and days of hibernation fit on one line. */
const RUN_MIN = 116;
const RUN_MAX = 190;
const GAP_MIN = 92;
const GAP_MAX = 136;
const DAY_S = 86_400;
const MONTH_S = 30 * DAY_S;

export const segmentWidth = (s: Pick<TimelineSegment, "state" | "durationMs">) => {
  const sec = Math.max(0, s.durationMs / 1000);
  if (s.state === "running") {
    const f = Math.min(1, Math.log2(sec + 1) / Math.log2(DAY_S + 1));
    return RUN_MIN + f * (RUN_MAX - RUN_MIN);
  }
  const f = Math.min(1, Math.log10(sec + 1) / Math.log10(MONTH_S + 1));
  return GAP_MIN + f * (GAP_MAX - GAP_MIN);
};

export type LaidSegment = TimelineSegment & {
  x: number;
  w: number;
};

export type Marker = {
  event: LifecycleEvent;
  x: number;
};

export const PAD = 24;

/**
 * Lays segments left to right and maps each lifecycle event to an x: at its
 * segment boundary, or for failures 15–85% along the segment by time.
 */
export const layoutTimeline = (
  segments: TimelineSegment[],
  events: LifecycleEvent[],
  now: number,
) => {
  let x = PAD;
  const laid: LaidSegment[] = segments.map((s) => {
    const w = segmentWidth(s);
    const item = {
      ...s,
      x,
      w,
    };
    x += w;
    return item;
  });
  const xAt = (iso: string, clamp = false) => {
    const t = Date.parse(iso);
    const s = laid.find((l) => t <= (l.to ? Date.parse(l.to) : now)) ?? laid.at(-1);
    if (!s) {
      return PAD;
    }
    const from = Date.parse(s.from);
    const to = s.to ? Date.parse(s.to) : now;
    let f = to > from ? (t - from) / (to - from) : 0;
    f = Math.min(1, Math.max(0, f));
    if (clamp) {
      f = Math.min(0.85, Math.max(0.15, f));
    }
    return s.x + f * s.w;
  };
  const markers: Marker[] = events.map((event) => ({
    event,
    x: !event.ok
      ? xAt(event.finishedAt, true)
      : event.kind === "hibernate"
        ? xAt(event.finishedAt)
        : xAt(event.startedAt),
  }));
  return {
    segments: laid,
    markers,
    width: x + PAD,
  };
};
