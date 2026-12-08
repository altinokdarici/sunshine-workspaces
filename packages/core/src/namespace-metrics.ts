import type {
  Distribution,
  ModelUsage,
  NamespaceMetrics,
  ToolUsage,
  WorkspaceState,
} from "@workspaces/contract";
import type { StoredMessage, StoredWorkspace } from "./store.js";
import { addTokens, emptyTokens, mergeModels, mergeTools } from "./usage.js";

const DAY_MS = 86_400_000;
const MAX_WORKSPACES = 200;
const MAX_ERRORS = 20;

const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

/** Mean, nearest-rank p50/p95 and max; all zero when empty. */
export const distribution = (values: number[]): Distribution => {
  const sorted = [
    ...values,
  ].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) {
    return {
      count: 0,
      avg: 0,
      p50: 0,
      p95: 0,
      max: 0,
    };
  }
  const rank = (q: number) => sorted[Math.max(0, Math.ceil(q * n) - 1)] ?? 0;
  return {
    count: n,
    avg: round4(sorted.reduce((a, b) => a + b, 0) / n),
    p50: rank(0.5),
    p95: rank(0.95),
    max: sorted[n - 1] ?? 0,
  };
};

const stateGroup = (s: WorkspaceState) =>
  s === "hibernated" || s === "hibernating" || s === "resuming"
    ? "hibernated"
    : s === "failed"
      ? "failed"
      : s === "deleting"
        ? undefined
        : "running";

/**
 * Rolls up the messages of a namespace's workspaces created in the last `days`
 * UTC days (today included).
 */
export const buildNamespaceMetrics = (
  workspaces: {
    workspace: StoredWorkspace;
    messages: StoredMessage[];
  }[],
  days: number,
  now: Date,
): NamespaceMetrics => {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const from = today - (days - 1) * DAY_MS;
  const daily = Array.from(
    {
      length: days,
    },
    (_, i) => ({
      date: new Date(from + i * DAY_MS).toISOString().slice(0, 10),
      messages: 0,
      workspaces: 0,
      aic: 0,
      tokens: 0,
      failed: 0,
      keys: new Set<string>(),
    }),
  );
  const states = {
    total: 0,
    running: 0,
    hibernated: 0,
    failed: 0,
  };
  const totals: NamespaceMetrics["totals"] = {
    workspaces: 0,
    messages: 0,
    done: 0,
    failed: 0,
    metered: 0,
    aic: 0,
    premiumRequests: 0,
    tokens: emptyTokens(),
    cacheHitRate: null,
    llmCalls: 0,
    toolCalls: 0,
    toolFailures: 0,
    errors: 0,
    activeMs: 0,
    successRate: null,
  };
  let nanoAiu = 0;
  const models: ModelUsage[] = [];
  const tools: ToolUsage[] = [];
  const byWorkspace: NamespaceMetrics["byWorkspace"] = [];
  const errors: NamespaceMetrics["errors"] = [];
  const perWs = {
    aic: [] as number[],
    tokens: [] as number[],
    messages: [] as number[],
  };

  for (const { workspace, messages } of workspaces) {
    const group = stateGroup(workspace.state);
    if (group) {
      states.total++;
      states[group]++;
    }
    const inRange = messages.filter((m) => {
      const t = Date.parse(m.createdAt);
      return t >= from && t < today + DAY_MS;
    });
    if (!inRange.length) {
      continue;
    }
    const row = {
      key: workspace.key,
      state: workspace.state,
      messages: inRange.length,
      failed: 0,
      aic: 0,
      tokens: 0,
      lastMessageAt: inRange.at(-1)?.createdAt ?? workspace.createdAt,
    };
    let wsNano = 0;
    let metered = false;
    for (const m of inRange) {
      const day = daily[Math.floor((Date.parse(m.createdAt) - from) / DAY_MS)];
      day?.keys.add(workspace.key);
      if (day) {
        day.messages++;
      }
      if (m.status === "done") {
        totals.done++;
      } else if (m.status === "failed") {
        totals.failed++;
        row.failed++;
        if (day) {
          day.failed++;
        }
        errors.push({
          key: workspace.key,
          messageId: m.id,
          at: m.finishedAt ?? m.createdAt,
          error: (m.error ?? "failed").slice(0, 300),
        });
      }
      if (m.startedAt && m.finishedAt) {
        totals.activeMs += Math.max(0, Date.parse(m.finishedAt) - Date.parse(m.startedAt));
      }
      const u = m.usage;
      if (!u) {
        continue;
      }
      metered = true;
      totals.metered++;
      wsNano += u.nanoAiu;
      totals.premiumRequests += u.premiumRequests;
      totals.tokens = addTokens(totals.tokens, u.tokens);
      totals.llmCalls += u.llm.calls;
      totals.toolCalls += u.toolCalls;
      totals.toolFailures += u.toolFailures;
      totals.errors += u.errors;
      const tok = u.tokens.input + u.tokens.output;
      row.tokens += tok;
      if (day) {
        day.aic += u.nanoAiu / 1e9;
        day.tokens += tok;
      }
      models.push(...u.models);
      tools.push(...u.tools);
    }
    nanoAiu += wsNano;
    row.aic = round4(wsNano / 1e9);
    totals.messages += inRange.length;
    totals.workspaces++;
    if (metered) {
      perWs.aic.push(row.aic);
      perWs.tokens.push(row.tokens);
      perWs.messages.push(row.messages);
    }
    byWorkspace.push(row);
  }

  totals.aic = round4(nanoAiu / 1e9);
  totals.premiumRequests = round4(totals.premiumRequests);
  totals.cacheHitRate = totals.tokens.input
    ? Math.min(1, totals.tokens.cacheRead / totals.tokens.input)
    : null;
  const finished = totals.done + totals.failed;
  totals.successRate = finished ? totals.done / finished : null;

  return {
    range: {
      from: new Date(from).toISOString(),
      to: now.toISOString(),
      days,
    },
    workspaces: states,
    totals,
    perWorkspace: {
      aic: distribution(perWs.aic),
      tokens: distribution(perWs.tokens),
      messages: distribution(perWs.messages),
    },
    daily: daily.map(({ keys, aic, ...d }) => ({
      ...d,
      aic: round4(aic),
      workspaces: keys.size,
    })),
    byModel: mergeModels(models),
    byTool: mergeTools(tools),
    byWorkspace: byWorkspace
      .sort((a, b) => b.aic - a.aic || b.messages - a.messages || a.key.localeCompare(b.key))
      .slice(0, MAX_WORKSPACES),
    errors: errors.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_ERRORS),
  };
};
