import { type SessionEvent, toolFailed } from "./usage.js";

/** A finished operation reconstructed from session events, timed by event timestamps. */
export type EventSpan = {
  /** `toolCallId` for tools and sub-agents, `chat-N` for model calls. */
  id: string;
  /** The sub-agent's `toolCallId` when the operation ran inside one. */
  parentId?: string;
  kind: "chat" | "tool" | "subagent";
  name: string;
  startMs: number;
  endMs: number;
  ok: boolean;
  attributes: Record<string, string | number | boolean>;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const obj = (v: unknown) =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const parentOf = (event: SessionEvent, data: Record<string, unknown>) =>
  str(data.parentToolCallId) ??
  str(
    (
      event as {
        agentId?: unknown;
      }
    ).agentId,
  );

/**
 * Model calls, tool calls and sub-agents of one message, as spans. A model call
 * ends at its `session.usage_record` and starts `duration` earlier; tools and
 * sub-agents pair start and complete events by `toolCallId`. Unpaired starts
 * end at the last event, marked not ok.
 */
export const buildSpans = (events: SessionEvent[]): EventSpan[] => {
  const spans: EventSpan[] = [];
  const open = new Map<string, EventSpan>();
  let last = Number.NaN;
  let chats = 0;

  for (const event of events) {
    const at = Date.parse(event.timestamp ?? "");
    if (!Number.isFinite(at)) {
      continue;
    }
    last = Number.isFinite(last) ? Math.max(last, at) : at;
    const data = obj(event.data);
    const parentId = parentOf(event, data);
    const parent = parentId
      ? {
          parentId,
        }
      : {};
    switch (event.type) {
      case "session.usage_record": {
        const u = obj(data.usage);
        const model = str(u.model) ?? "unknown";
        const ms = num(u.duration) ?? 0;
        const attributes: EventSpan["attributes"] = {
          "gen_ai.operation.name": "chat",
          "gen_ai.request.model": model,
          "gen_ai.usage.input_tokens": num(u.inputTokens) ?? 0,
          "gen_ai.usage.output_tokens": num(u.outputTokens) ?? 0,
          "gen_ai.usage.cache_read_tokens": num(u.cacheReadTokens) ?? 0,
        };
        const initiator = str(u.initiator);
        if (initiator) {
          attributes["copilot.initiator"] = initiator;
        }
        const ttft = num(u.timeToFirstTokenMs);
        if (ttft !== undefined) {
          attributes["gen_ai.server.time_to_first_token_ms"] = ttft;
        }
        spans.push({
          id: `chat-${chats++}`,
          ...parent,
          kind: "chat",
          name: `chat ${model}`,
          startMs: at - ms,
          endMs: at,
          ok: true,
          attributes,
        });
        break;
      }
      case "tool.execution_start":
      case "subagent.started": {
        const id = str(data.toolCallId);
        if (!id) {
          break;
        }
        const tool = event.type === "tool.execution_start";
        const name = (tool ? str(data.toolName) : str(data.agentName)) ?? "unknown";
        open.set(`${event.type}:${id}`, {
          id,
          ...parent,
          kind: tool ? "tool" : "subagent",
          name: tool ? `execute_tool ${name}` : `invoke_agent ${name}`,
          startMs: at,
          endMs: at,
          ok: false,
          attributes: tool
            ? {
                "gen_ai.tool.name": name,
                "gen_ai.tool.call.id": id,
              }
            : {
                "gen_ai.agent.name": name,
              },
        });
        break;
      }
      case "tool.execution_complete":
      case "subagent.completed":
      case "subagent.failed": {
        const id = str(data.toolCallId);
        const startType =
          event.type === "tool.execution_complete" ? "tool.execution_start" : "subagent.started";
        const span = id ? open.get(`${startType}:${id}`) : undefined;
        if (!span) {
          break;
        }
        open.delete(`${startType}:${id}`);
        span.endMs = at;
        span.ok =
          event.type === "tool.execution_complete"
            ? !toolFailed(data)
            : event.type === "subagent.completed";
        const exitCode = num(obj(data.shellExecution).exitCode);
        if (exitCode !== undefined) {
          span.attributes["process.exit.code"] = exitCode;
        }
        spans.push(span);
        break;
      }
    }
  }
  for (const span of open.values()) {
    span.endMs = Math.max(span.startMs, last);
    spans.push(span);
  }
  return spans.sort((a, b) => a.startMs - b.startMs);
};
