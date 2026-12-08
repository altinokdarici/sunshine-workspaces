import { describe, expect, it } from "vitest";
import { buildSpans } from "./spans.js";

const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
const t0 = Date.UTC(2026, 0, 1);

describe("buildSpans", () => {
  it("maps model calls, tools and sub-agents to timed, nested spans", () => {
    const spans = buildSpans([
      {
        type: "session.usage_record",
        timestamp: at(1000),
        data: {
          usage: {
            model: "m",
            duration: 800,
            inputTokens: 10,
            outputTokens: 2,
            initiator: "user",
          },
        },
      },
      {
        type: "subagent.started",
        timestamp: at(1100),
        data: {
          toolCallId: "task-1",
          agentName: "explore",
        },
      },
      {
        type: "tool.execution_start",
        timestamp: at(1200),
        agentId: "task-1",
        data: {
          toolCallId: "t1",
          toolName: "bash",
        },
      } as never,
      {
        type: "tool.execution_complete",
        timestamp: at(1500),
        data: {
          toolCallId: "t1",
          success: true,
          shellExecution: {
            exitCode: 2,
          },
        },
      },
      {
        type: "subagent.completed",
        timestamp: at(2000),
        data: {
          toolCallId: "task-1",
        },
      },
      {
        type: "tool.execution_start",
        timestamp: at(2100),
        data: {
          toolCallId: "t2",
          toolName: "view",
        },
      },
    ]);
    expect(
      spans.map((s) => [
        s.name,
        s.parentId,
        s.startMs - t0,
        s.endMs - t0,
        s.ok,
      ]),
    ).toEqual([
      [
        "chat m",
        undefined,
        200,
        1000,
        true,
      ],
      [
        "invoke_agent explore",
        undefined,
        1100,
        2000,
        true,
      ],
      // Non-zero exit code fails the tool even though success is true.
      [
        "execute_tool bash",
        "task-1",
        1200,
        1500,
        false,
      ],
      // Never completed: ends at the last event, not ok.
      [
        "execute_tool view",
        undefined,
        2100,
        2100,
        false,
      ],
    ]);
    expect(spans[0]?.attributes).toMatchObject({
      "gen_ai.request.model": "m",
      "gen_ai.usage.input_tokens": 10,
      "copilot.initiator": "user",
    });
    expect(spans[2]?.attributes["process.exit.code"]).toBe(2);
  });
});
