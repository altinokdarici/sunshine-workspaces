import type { LifecycleEvent, TimelineSegment } from "@workspaces/contract";
import { describe, expect, it } from "vitest";
import { layoutTimeline, PAD, segmentWidth } from "./timeline.js";

const at = (s: number) => new Date(s * 1000).toISOString();

describe("segmentWidth", () => {
  it("is log-scaled and clamped per state", () => {
    expect(
      segmentWidth({
        state: "running",
        durationMs: 0,
      }),
    ).toBe(116);
    expect(
      segmentWidth({
        state: "running",
        durationMs: 1e12,
      }),
    ).toBe(190);
    expect(
      segmentWidth({
        state: "hibernated",
        durationMs: 0,
      }),
    ).toBe(92);
    expect(
      segmentWidth({
        state: "hibernated",
        durationMs: 1e12,
      }),
    ).toBe(136);
    expect(
      segmentWidth({
        state: "running",
        durationMs: 60_000,
      }),
    ).toBeLessThan(
      segmentWidth({
        state: "running",
        durationMs: 3_600_000,
      }),
    );
  });
});

describe("layoutTimeline", () => {
  const segments: TimelineSegment[] = [
    {
      state: "running",
      from: at(0),
      to: at(100),
      durationMs: 100_000,
      messages: 1,
    },
    {
      state: "hibernated",
      from: at(100),
      to: at(200),
      durationMs: 100_000,
      messages: 0,
    },
    {
      state: "running",
      from: at(200),
      durationMs: 50_000,
      messages: 0,
    },
  ];
  const ev = (kind: LifecycleEvent["kind"], s: number, ok = true): LifecycleEvent => ({
    id: `${kind}-${s}`,
    kind,
    trigger: "api",
    startedAt: at(s),
    finishedAt: at(s),
    durationMs: 0,
    ok,
  });

  it("places segments end to end and markers on boundaries", () => {
    const out = layoutTimeline(
      segments,
      [
        ev("create", 0),
        ev("hibernate", 100),
        ev("resume", 200),
        ev("hibernate", 150, false),
      ],
      250_000,
    );
    const [a, b, c] = out.segments;
    expect(a?.x).toBe(PAD);
    expect(b?.x).toBe(PAD + (a?.w ?? 0));
    expect(out.width).toBe((c?.x ?? 0) + (c?.w ?? 0) + PAD);
    const xs = out.markers.map((m) => m.x);
    expect(xs[0]).toBe(PAD);
    expect(xs[1]).toBe(b?.x);
    expect(xs[2]).toBe(c?.x);
    // A failure is drawn inside its segment, never on an edge.
    expect(xs[3]).toBeGreaterThan(b?.x ?? 0);
    expect(xs[3]).toBeLessThan((b?.x ?? 0) + (b?.w ?? 0));
  });
});
