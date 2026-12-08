import { describe, expect, it } from "vitest";
import { emptyLatency, observe } from "./latency.js";
import { boxTimeline, statPair } from "./metrics.js";
import { buildUsage, mergeTools, type SessionEvent } from "./usage.js";

const usageRecord = (ts: string, usage: Record<string, unknown>): SessionEvent => ({
  type: "session.usage_record",
  timestamp: ts,
  data: {
    usage,
  },
});

describe("buildUsage", () => {
  it("sums model calls and counts premium requests from user calls only", () => {
    const usage = buildUsage([
      {
        type: "session.resume",
        data: {
          copilotVersion: "1.0.122",
        },
      },
      usageRecord("2026-01-01T00:00:01Z", {
        model: "m1",
        initiator: "user",
        cost: 1,
        duration: 900,
        inputTokens: 1000,
        outputTokens: 100,
        cacheReadTokens: 800,
        cacheWriteTokens: 10,
        reasoningTokens: 5,
        copilotUsage: {
          totalNanoAiu: 2_500_000_000,
        },
      }),
      usageRecord("2026-01-01T00:00:05Z", {
        model: "m1",
        initiator: "agent",
        cost: 1,
        duration: 4000,
        inputTokens: 2000,
        outputTokens: 50,
        cacheReadTokens: 1500,
        copilotUsage: {
          totalNanoAiu: 123_456_789,
        },
      }),
    ]);
    expect(usage).toMatchObject({
      aic: 2.6235,
      nanoAiu: 2_623_456_789,
      premiumRequests: 1,
      tokens: {
        input: 3000,
        output: 150,
        cacheRead: 2300,
        cacheWrite: 10,
        reasoning: 5,
      },
      llm: {
        calls: 2,
        userCalls: 1,
        agentCalls: 1,
      },
      copilotVersion: "1.0.122",
    });
    expect(usage?.llm.latency).toMatchObject({
      count: 2,
      minMs: 900,
      maxMs: 4000,
      p50Ms: 1000,
      p95Ms: 4000,
    });
    expect(usage?.models).toHaveLength(1);
    expect(usage?.models[0]?.calls).toBe(2);
  });

  it("pairs tool calls and treats a non-zero exit code as a failure", () => {
    const usage = buildUsage([
      {
        type: "tool.execution_start",
        timestamp: "2026-01-01T00:00:00.000Z",
        data: {
          toolCallId: "a",
          toolName: "bash",
        },
      },
      {
        type: "tool.execution_start",
        timestamp: "2026-01-01T00:00:00.000Z",
        data: {
          toolCallId: "b",
          toolName: "view",
        },
      },
      {
        type: "tool.execution_complete",
        timestamp: "2026-01-01T00:00:01.500Z",
        data: {
          toolCallId: "a",
          success: true,
          shellExecution: {
            exitCode: 127,
          },
        },
      },
      {
        type: "tool.execution_complete",
        timestamp: "2026-01-01T00:00:00.200Z",
        data: {
          toolCallId: "b",
          success: true,
        },
      },
      {
        type: "subagent.started",
        data: {
          toolCallId: "c",
        },
      },
      {
        type: "abort",
        data: {},
      },
    ]);
    expect(usage).toMatchObject({
      toolCalls: 2,
      toolFailures: 1,
      subagents: 1,
      errors: 1,
      aborted: true,
      llm: {
        calls: 0,
      },
    });
    expect(
      usage?.tools.map((t) => [
        t.tool,
        t.calls,
        t.failures,
        t.latency.sumMs,
      ]),
    ).toEqual([
      [
        "bash",
        1,
        1,
        1500,
      ],
      [
        "view",
        1,
        0,
        200,
      ],
    ]);
  });

  it("returns undefined without events", () => {
    expect(buildUsage([])).toBeUndefined();
  });

  it("caps tools at 32, merging the rest into other", () => {
    const tools = Array.from(
      {
        length: 40,
      },
      (_, i) => ({
        tool: `t${i}`,
        calls: 40 - i,
        failures: 0,
        latency: emptyLatency(),
      }),
    );
    const merged = mergeTools(tools);
    expect(merged).toHaveLength(32);
    expect(merged.at(-1)).toMatchObject({
      tool: "other",
      calls: 9 + 8 + 7 + 6 + 5 + 4 + 3 + 2 + 1,
    });
  });
});

describe("latency", () => {
  it("returns the bucket upper bound clamped to min and max", () => {
    let l = emptyLatency();
    for (const ms of [
      100,
      300,
      400,
      70_000,
    ]) {
      l = observe(l, ms);
    }
    expect(l.buckets.slice(0, 2)).toEqual([
      1,
      2,
    ]);
    expect(l.buckets.at(-1)).toBe(1);
    expect(l.p50Ms).toBe(500);
    expect(l.p95Ms).toBe(70_000);
    expect(observe(emptyLatency(), 120).p50Ms).toBe(120);
  });
});

describe("box lifecycle", () => {
  const event = (
    kind: "create" | "hibernate" | "resume",
    startedAt: string,
    finishedAt: string,
    ok = true,
  ) => ({
    id: startedAt,
    kind,
    trigger: "api" as const,
    startedAt,
    finishedAt,
    durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
    ok,
  });

  it("splits time into running and hibernated segments", () => {
    const events = [
      event("create", "2026-01-01T00:00:00Z", "2026-01-01T00:00:02Z"),
      event("hibernate", "2026-01-01T01:00:00Z", "2026-01-01T01:00:10Z"),
      event("resume", "2026-01-01T03:00:00Z", "2026-01-01T03:00:01Z", false),
      event("resume", "2026-01-02T01:00:10Z", "2026-01-02T01:00:13Z"),
    ];
    const segments = boxTimeline(
      "2026-01-01T00:00:00Z",
      events,
      [
        {
          startedAt: "2026-01-01T00:30:00Z",
        },
        {
          startedAt: "2026-01-02T01:00:20Z",
        },
      ],
      new Date("2026-01-02T02:00:10Z"),
    );
    expect(segments).toEqual([
      {
        state: "running",
        from: "2026-01-01T00:00:00Z",
        to: "2026-01-01T01:00:10.000Z",
        durationMs: 3_610_000,
        messages: 1,
      },
      {
        state: "hibernated",
        from: "2026-01-01T01:00:10Z",
        to: "2026-01-02T01:00:10.000Z",
        durationMs: 86_400_000,
        messages: 0,
      },
      {
        state: "running",
        from: "2026-01-02T01:00:10Z",
        durationMs: 3_600_000,
        messages: 1,
      },
    ]);
  });

  it("starts at the workspace creation without a create event", () => {
    const segments = boxTimeline(
      "2026-01-01T00:00:00Z",
      [
        event("hibernate", "2026-01-01T00:10:00Z", "2026-01-01T00:10:00Z"),
      ],
      [],
      new Date("2026-01-01T00:20:00Z"),
    );
    expect(
      segments.map((s) => [
        s.state,
        s.durationMs,
      ]),
    ).toEqual([
      [
        "running",
        600_000,
      ],
      [
        "hibernated",
        600_000,
      ],
    ]);
  });

  it("computes the median and max of successful durations", () => {
    const events = [
      event("resume", "2026-01-01T00:00:00Z", "2026-01-01T00:00:01Z"),
      event("resume", "2026-01-01T00:00:00Z", "2026-01-01T00:00:03Z"),
      event("resume", "2026-01-01T00:00:00Z", "2026-01-01T00:00:09Z", false),
    ];
    expect(statPair(events, "resume")).toEqual({
      count: 2,
      p50Ms: 2000,
      maxMs: 3000,
    });
    expect(statPair(events, "create")).toEqual({
      count: 0,
    });
  });
});
