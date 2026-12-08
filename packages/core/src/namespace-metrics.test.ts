import type { MessageUsage } from "@workspaces/contract";
import { describe, expect, it } from "vitest";
import { emptyLatency } from "./latency.js";
import { buildNamespaceMetrics, distribution } from "./namespace-metrics.js";
import type { StoredMessage, StoredWorkspace } from "./store.js";

const now = new Date("2026-03-10T12:00:00Z");

const workspace = (key: string, state: StoredWorkspace["state"]): StoredWorkspace => ({
  key,
  state,
  image: "img",
  ttl: "P14D",
  labels: {},
  pendingMessages: 0,
  createdAt: "2026-01-01T00:00:00Z",
  lastActiveAt: "2026-01-01T00:00:00Z",
  expiresAt: "2026-12-01T00:00:00Z",
  boxRef: {
    id: key,
  } as StoredWorkspace["boxRef"],
});

const usage = (aic: number, tool: string): MessageUsage => ({
  aic,
  nanoAiu: aic * 1e9,
  premiumRequests: 1,
  tokens: {
    input: 100,
    output: 10,
    cacheRead: 50,
    cacheWrite: 0,
    reasoning: 0,
  },
  llm: {
    calls: 2,
    userCalls: 1,
    agentCalls: 1,
    latency: emptyLatency(),
  },
  models: [
    {
      model: "m",
      calls: 2,
      tokens: {
        input: 100,
        output: 10,
        cacheRead: 50,
        cacheWrite: 0,
        reasoning: 0,
      },
      nanoAiu: aic * 1e9,
      latency: emptyLatency(),
    },
  ],
  tools: [
    {
      tool,
      calls: 1,
      failures: 0,
      latency: emptyLatency(),
    },
  ],
  toolCalls: 1,
  toolFailures: 0,
  subagents: 0,
  errors: 0,
  aborted: false,
});

const message = (
  id: string,
  createdAt: string,
  status: StoredMessage["status"],
  extra: Partial<StoredMessage> = {},
): StoredMessage => ({
  id,
  text: id,
  status,
  createdAt,
  ...extra,
});

describe("distribution", () => {
  it("uses nearest-rank percentiles", () => {
    expect(
      distribution([
        4,
        1,
        3,
        2,
      ]),
    ).toEqual({
      count: 4,
      avg: 2.5,
      p50: 2,
      p95: 4,
      max: 4,
    });
    expect(distribution([]).count).toBe(0);
  });
});

describe("buildNamespaceMetrics", () => {
  it("rolls up messages in range by day, workspace, model and tool", () => {
    const m = buildNamespaceMetrics(
      [
        {
          workspace: workspace("a", "ready"),
          messages: [
            message("old", "2026-02-01T00:00:00Z", "done", {
              usage: usage(100, "bash"),
            }),
            message("a1", "2026-03-04T08:00:00Z", "done", {
              startedAt: "2026-03-04T08:00:00Z",
              finishedAt: "2026-03-04T08:00:05Z",
              usage: usage(2, "bash"),
            }),
            message("a2", "2026-03-10T08:00:00Z", "failed", {
              finishedAt: "2026-03-10T08:01:00Z",
              error: "boom",
            }),
          ],
        },
        {
          workspace: workspace("b", "hibernated"),
          messages: [
            message("b1", "2026-03-10T09:00:00Z", "done", {
              usage: usage(1, "view"),
            }),
          ],
        },
        {
          workspace: workspace("c", "failed"),
          messages: [],
        },
      ],
      7,
      now,
    );
    expect(m.range).toEqual({
      from: "2026-03-04T00:00:00.000Z",
      to: now.toISOString(),
      days: 7,
    });
    expect(m.workspaces).toEqual({
      total: 3,
      running: 1,
      hibernated: 1,
      failed: 1,
    });
    expect(m.totals).toMatchObject({
      workspaces: 2,
      messages: 3,
      done: 2,
      failed: 1,
      metered: 2,
      aic: 3,
      premiumRequests: 2,
      activeMs: 5000,
      cacheHitRate: 0.5,
    });
    expect(m.totals.successRate).toBeCloseTo(2 / 3);
    expect(m.perWorkspace.aic).toMatchObject({
      count: 2,
      avg: 1.5,
      max: 2,
    });
    expect(m.daily).toHaveLength(7);
    expect(m.daily[0]).toEqual({
      date: "2026-03-04",
      messages: 1,
      workspaces: 1,
      aic: 2,
      tokens: 110,
      failed: 0,
    });
    expect(m.daily[6]).toMatchObject({
      date: "2026-03-10",
      messages: 2,
      workspaces: 2,
      failed: 1,
    });
    expect(m.byModel).toMatchObject([
      {
        model: "m",
        calls: 4,
      },
    ]);
    expect(m.byTool.map((t) => t.tool).sort()).toEqual([
      "bash",
      "view",
    ]);
    expect(
      m.byWorkspace.map((w) => [
        w.key,
        w.aic,
        w.failed,
      ]),
    ).toEqual([
      [
        "a",
        2,
        1,
      ],
      [
        "b",
        1,
        0,
      ],
    ]);
    expect(m.errors).toEqual([
      {
        key: "a",
        messageId: "a2",
        at: "2026-03-10T08:01:00Z",
        error: "boom",
      },
    ]);
  });
});
