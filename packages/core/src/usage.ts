import type { MessageUsage, ModelUsage, TokenCounts, ToolUsage } from "@workspaces/contract";
import { emptyLatency, mergeLatency, observe } from "./latency.js";

const MAX_MODELS = 8;
const MAX_TOOLS = 32;
const OTHER = "other";

/** A parsed session-log event; fields are checked before use. */
export type SessionEvent = {
  type: string;
  timestamp?: string;
  data?: Record<string, unknown>;
};

export const emptyTokens = (): TokenCounts => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
});

export const addTokens = (a: TokenCounts, b: TokenCounts): TokenCounts => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  reasoning: a.reasoning + b.reasoning,
});

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const obj = (v: unknown) =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

export const parseEvent = (line: string): SessionEvent | undefined => {
  try {
    const e = JSON.parse(line) as unknown;
    const o = obj(e);
    return o && typeof o.type === "string" ? (o as SessionEvent) : undefined;
  } catch {
    return undefined;
  }
};

/** A tool call failed: `success: false`, or a shell command exited non-zero. */
export const toolFailed = (data: Record<string, unknown>) =>
  data.success === false || num(obj(data.shellExecution)?.exitCode) !== 0;

const capped = <
  T extends {
    calls: number;
  },
>(
  items: T[],
  max: number,
  order: (a: T, b: T) => number,
  name: (t: T) => string,
  merge: (a: T, b: T) => T,
  other: (t: T) => T,
) => {
  const byName = new Map<string, T>();
  for (const item of items) {
    const existing = byName.get(name(item));
    byName.set(name(item), existing ? merge(existing, item) : item);
  }
  const sorted = [
    ...byName.values(),
  ].sort(order);
  if (sorted.length <= max) {
    return sorted;
  }
  const kept = sorted.filter((t) => name(t) !== OTHER).slice(0, max - 1);
  const rest = sorted.filter((t) => !kept.includes(t));
  const merged = rest.slice(1).reduce(merge, other(rest[0] as T));
  return [
    ...kept,
    merged,
  ];
};

/** Merges models by name: at most 8, by nanoAiu then calls, the rest as `other`. */
export const mergeModels = (models: ModelUsage[], max = MAX_MODELS) =>
  capped(
    models,
    max,
    (a, b) => b.nanoAiu - a.nanoAiu || b.calls - a.calls,
    (m) => m.model,
    (a, b) => ({
      model: a.model,
      calls: a.calls + b.calls,
      tokens: addTokens(a.tokens, b.tokens),
      nanoAiu: a.nanoAiu + b.nanoAiu,
      latency: mergeLatency(a.latency, b.latency),
    }),
    (m) => ({
      ...m,
      model: OTHER,
    }),
  );

/** Merges tools by name: at most 32, by calls, the rest as `other`. */
export const mergeTools = (tools: ToolUsage[], max = MAX_TOOLS) =>
  capped(
    tools,
    max,
    (a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool),
    (t) => t.tool,
    (a, b) => ({
      tool: a.tool,
      calls: a.calls + b.calls,
      failures: a.failures + b.failures,
      latency: mergeLatency(a.latency, b.latency),
    }),
    (t) => ({
      ...t,
      tool: OTHER,
    }),
  );

const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

/**
 * Computes one message's usage from its Copilot session events (the lines
 * after its turn marker). Model calls come from `session.usage_record`, tool
 * calls from paired `tool.execution_start`/`complete`. `session.shutdown`
 * totals are cumulative across `--resume`, so they are not used. Returns
 * undefined when there are no events.
 */
export const buildUsage = (events: SessionEvent[]): MessageUsage | undefined => {
  if (!events.length) {
    return undefined;
  }
  let tokens = emptyTokens();
  let nanoAiu = 0;
  let premiumRequests = 0;
  let calls = 0;
  let userCalls = 0;
  let agentCalls = 0;
  let latency = emptyLatency();
  const models: ModelUsage[] = [];
  const tools: ToolUsage[] = [];
  const started = new Map<
    string,
    {
      name: string;
      at: number;
    }
  >();
  let toolCalls = 0;
  let toolFailures = 0;
  let subagents = 0;
  let errors = 0;
  let aborted = false;
  let copilotVersion: string | undefined;

  for (const event of events) {
    const data = obj(event.data) ?? {};
    const at = Date.parse(event.timestamp ?? "");
    switch (event.type) {
      case "session.start":
      case "session.resume":
        copilotVersion = str(data.copilotVersion)?.slice(0, 32) ?? copilotVersion;
        break;
      case "session.usage_record": {
        const u = obj(data.usage);
        if (!u) {
          break;
        }
        const t: TokenCounts = {
          input: num(u.inputTokens),
          output: num(u.outputTokens),
          cacheRead: num(u.cacheReadTokens),
          cacheWrite: num(u.cacheWriteTokens),
          reasoning: num(u.reasoningTokens),
        };
        const nano = num(obj(u.copilotUsage)?.totalNanoAiu);
        const ms = num(u.duration);
        tokens = addTokens(tokens, t);
        nanoAiu += nano;
        calls++;
        // Only user-initiated calls are billed as premium requests.
        if (u.initiator === "user") {
          userCalls++;
          premiumRequests += num(u.cost);
        } else {
          agentCalls++;
        }
        latency = observe(latency, ms);
        models.push({
          model: str(u.model) ?? "unknown",
          calls: 1,
          tokens: t,
          nanoAiu: nano,
          latency: observe(emptyLatency(), ms),
        });
        break;
      }
      case "tool.execution_start": {
        const id = str(data.toolCallId);
        if (id) {
          started.set(id, {
            name: str(data.toolName) ?? "unknown",
            at,
          });
        }
        break;
      }
      case "tool.execution_complete": {
        const id = str(data.toolCallId) ?? "";
        const start = started.get(id);
        started.delete(id);
        const failed = toolFailed(data);
        toolCalls++;
        if (failed) {
          toolFailures++;
        }
        const ms = start && Number.isFinite(at) && Number.isFinite(start.at) ? at - start.at : 0;
        tools.push({
          tool: start?.name ?? str(data.toolName) ?? "unknown",
          calls: 1,
          failures: failed ? 1 : 0,
          latency: observe(emptyLatency(), ms),
        });
        break;
      }
      case "subagent.started":
        subagents++;
        break;
      case "session.error":
        errors++;
        break;
      case "abort":
        aborted = true;
        errors++;
        break;
    }
  }

  return {
    aic: round4(nanoAiu / 1e9),
    nanoAiu,
    premiumRequests: round4(premiumRequests),
    tokens,
    llm: {
      calls,
      userCalls,
      agentCalls,
      latency,
    },
    models: mergeModels(models),
    tools: mergeTools(tools),
    toolCalls,
    toolFailures,
    subagents,
    errors,
    aborted,
    ...(copilotVersion
      ? {
          copilotVersion,
        }
      : {}),
  };
};
