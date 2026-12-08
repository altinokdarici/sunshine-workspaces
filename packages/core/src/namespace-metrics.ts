import type { Distribution, NamespaceMetrics, WorkspaceState } from "@workspaces/contract";
import type { DayBucket } from "./aggregates.js";
import type { Store, StoredWorkspace } from "./store.js";
import { addTokens, emptyTokens, mergeModels, mergeTools } from "./usage.js";

const DAY_MS = 86_400_000;
const MAX_WORKSPACES = 200;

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
 * Rolls up a namespace's finished messages created in the last `days` UTC days
 * (today included), from the running totals the store keeps: one day bucket
 * and the workspace-days per day, the recent errors and the state counter.
 * Never reads messages.
 */
export const namespaceMetrics = async (
  store: Store,
  namespace: string,
  days: number,
  now: Date,
): Promise<NamespaceMetrics> => {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const from = today - (days - 1) * DAY_MS;
  const dates = Array.from(
    {
      length: days,
    },
    (_, i) => new Date(from + i * DAY_MS).toISOString().slice(0, 10),
  );
  const [agg, counts] = await Promise.all([
    store.aggregates.read(namespace, dates),
    store.aggregates.states(namespace),
  ]);

  const states = {
    total: 0,
    running: 0,
    hibernated: 0,
    failed: 0,
  };
  for (const [state, n] of Object.entries(counts)) {
    const group = stateGroup(state as WorkspaceState);
    if (group && n) {
      states.total += n;
      states[group] += n;
    }
  }

  const sum = agg.days.reduce<DayBucket>(
    (a, d) =>
      d
        ? {
            messages: a.messages + d.messages,
            done: a.done + d.done,
            failed: a.failed + d.failed,
            metered: a.metered + d.metered,
            nanoAiu: a.nanoAiu + d.nanoAiu,
            premiumRequests: a.premiumRequests + d.premiumRequests,
            tokens: addTokens(a.tokens, d.tokens),
            llmCalls: a.llmCalls + d.llmCalls,
            toolCalls: a.toolCalls + d.toolCalls,
            toolFailures: a.toolFailures + d.toolFailures,
            errors: a.errors + d.errors,
            activeMs: a.activeMs + d.activeMs,
            models: [
              ...a.models,
              ...d.models,
            ],
            tools: [
              ...a.tools,
              ...d.tools,
            ],
          }
        : a,
    {
      messages: 0,
      done: 0,
      failed: 0,
      metered: 0,
      nanoAiu: 0,
      premiumRequests: 0,
      tokens: emptyTokens(),
      llmCalls: 0,
      toolCalls: 0,
      toolFailures: 0,
      errors: 0,
      activeMs: 0,
      models: [],
      tools: [],
    },
  );

  const perKey = new Map<
    string,
    {
      messages: number;
      failed: number;
      metered: number;
      nanoAiu: number;
      tokens: number;
      lastMessageAt: string;
    }
  >();
  const dayKeys = new Map<string, number>();
  for (const wd of agg.workspaceDays) {
    dayKeys.set(wd.date, (dayKeys.get(wd.date) ?? 0) + 1);
    const w = perKey.get(wd.key);
    perKey.set(
      wd.key,
      w
        ? {
            messages: w.messages + wd.messages,
            failed: w.failed + wd.failed,
            metered: w.metered + wd.metered,
            nanoAiu: w.nanoAiu + wd.nanoAiu,
            tokens: w.tokens + wd.tokens,
            lastMessageAt:
              wd.lastMessageAt.localeCompare(w.lastMessageAt) > 0
                ? wd.lastMessageAt
                : w.lastMessageAt,
          }
        : {
            ...wd,
          },
    );
  }
  // Workspaces that no longer exist still count in totals, not per workspace.
  const live = (
    await Promise.all(
      [
        ...perKey.keys(),
      ].map(
        async (key) =>
          [
            key,
            (await store.workspaces.get(namespace, key))?.value,
          ] as const,
      ),
    )
  ).filter(
    (
      e,
    ): e is readonly [
      string,
      StoredWorkspace,
    ] => Boolean(e[1]),
  );

  const byWorkspace: NamespaceMetrics["byWorkspace"] = [];
  const perWs = {
    aic: [] as number[],
    tokens: [] as number[],
    messages: [] as number[],
  };
  for (const [key, workspace] of live) {
    const w = perKey.get(key);
    if (!w) {
      continue;
    }
    const row = {
      key,
      state: workspace.state,
      messages: w.messages,
      failed: w.failed,
      aic: round4(w.nanoAiu / 1e9),
      tokens: w.tokens,
      lastMessageAt: w.lastMessageAt,
    };
    if (w.metered) {
      perWs.aic.push(row.aic);
      perWs.tokens.push(row.tokens);
      perWs.messages.push(row.messages);
    }
    byWorkspace.push(row);
  }

  const finished = sum.done + sum.failed;
  const fromIso = new Date(from).toISOString();
  return {
    range: {
      from: fromIso,
      to: now.toISOString(),
      days,
    },
    workspaces: states,
    totals: {
      workspaces: live.length,
      messages: sum.messages,
      done: sum.done,
      failed: sum.failed,
      metered: sum.metered,
      aic: round4(sum.nanoAiu / 1e9),
      premiumRequests: round4(sum.premiumRequests),
      tokens: sum.tokens,
      cacheHitRate: sum.tokens.input ? Math.min(1, sum.tokens.cacheRead / sum.tokens.input) : null,
      llmCalls: sum.llmCalls,
      toolCalls: sum.toolCalls,
      toolFailures: sum.toolFailures,
      errors: sum.errors,
      activeMs: sum.activeMs,
      successRate: finished ? sum.done / finished : null,
    },
    perWorkspace: {
      aic: distribution(perWs.aic),
      tokens: distribution(perWs.tokens),
      messages: distribution(perWs.messages),
    },
    daily: dates.map((date, i) => {
      const d = agg.days[i];
      return {
        date,
        messages: d?.messages ?? 0,
        workspaces: dayKeys.get(date) ?? 0,
        aic: round4((d?.nanoAiu ?? 0) / 1e9),
        tokens: d ? d.tokens.input + d.tokens.output : 0,
        failed: d?.failed ?? 0,
      };
    }),
    byModel: mergeModels(sum.models),
    byTool: mergeTools(sum.tools),
    byWorkspace: byWorkspace
      .sort((a, b) => b.aic - a.aic || b.messages - a.messages || a.key.localeCompare(b.key))
      .slice(0, MAX_WORKSPACES),
    errors: agg.errors
      .filter((e) => e.createdAt >= fromIso)
      .map(({ key, messageId, at, error }) => ({
        key,
        messageId,
        at,
        error,
      })),
  };
};
