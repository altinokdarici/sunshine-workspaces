import type {
  MessageUsage,
  ModelUsage,
  NamespaceMetrics,
  ToolUsage,
  WorkspaceState,
} from "@workspaces/contract";
import { createMemoryStore, type Json } from "@workspaces/store";
import { describe, expect, it } from "vitest";
import { emptyLatency } from "./latency.js";
import { createMetrics } from "./metrics.js";
import { distribution, namespaceMetrics } from "./namespace-metrics.js";
import type { NamespaceDef } from "./namespaces.js";
import { createStore, type StoredMessage, type StoredWorkspace } from "./store.js";
import { addTokens, emptyTokens, mergeModels, mergeTools } from "./usage.js";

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

const DAY_MS = 86_400_000;
const MAX_WORKSPACES = 200;
const MAX_ERRORS = 20;
const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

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
/** The original full recomputation from every message, kept as the reference. */
const buildNamespaceMetrics = (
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

type Data = {
  workspace: StoredWorkspace;
  messages: StoredMessage[];
}[];

/** Writes `data` the way the service does: queued, then finished. */
const incremental = async (data: Data) => {
  const store = createStore(createMemoryStore());
  for (const { workspace, messages } of data) {
    await store.workspaces.create("ns", workspace);
    for (const m of messages) {
      await store.messages.create("ns", workspace.key, {
        id: m.id,
        text: m.text,
        status: "queued",
        createdAt: m.createdAt,
      });
      const current = await store.messages.get("ns", workspace.key, m.id);
      await store.messages.update("ns", workspace.key, m, current?.etag ?? "");
    }
  }
  return store;
};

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

const data = (): Data => [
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
];

describe("namespaceMetrics", () => {
  it("matches the full recomputation from every message", async () => {
    const store = await incremental(data());
    for (const days of [
      7,
      30,
      90,
    ]) {
      expect(await namespaceMetrics(store, "ns", days, now)).toEqual(
        buildNamespaceMetrics(data(), days, now),
      );
    }
  });

  it("rolls up messages in range by day, workspace, model and tool", async () => {
    const m = await namespaceMetrics(await incremental(data()), "ns", 7, now);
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

  it("counts a message once, when it finishes", async () => {
    const store = await incremental(data());
    const a2 = await store.messages.get("ns", "a", "a2");
    await store.messages.update(
      "ns",
      "a",
      {
        ...(a2?.value as StoredMessage),
        error: "again",
      },
      a2?.etag ?? "",
    );
    expect((await namespaceMetrics(store, "ns", 7, now)).totals.messages).toBe(3);
  });

  it("keeps workspace state counts with every workspace write", async () => {
    const store = await incremental(data());
    const a = await store.workspaces.get("ns", "a");
    await store.workspaces.update(
      "ns",
      {
        ...(a?.value as StoredWorkspace),
        state: "hibernated",
      },
      a?.etag ?? "",
    );
    const c = await store.workspaces.get("ns", "c");
    await store.workspaces.delete("ns", "c", c?.etag ?? "");
    expect(await store.aggregates.states("ns")).toEqual({
      ready: 0,
      hibernated: 2,
      failed: 0,
    });
    expect(await store.workspaces.count("ns")).toBe(2);
    expect(await store.workspaces.update("ns", a?.value as StoredWorkspace, "stale")).toBe(false);
  });
});

describe("metrics.backfill", () => {
  it("counts messages stored before totals existed, once", async () => {
    const backend = createMemoryStore();
    for (const { workspace, messages } of data()) {
      await backend.batch([
        {
          type: "put",
          partition: "workspaces/ns",
          key: workspace.key,
          value: workspace as unknown as Json,
        },
      ]);
      if (messages.length) {
        await backend.batch(
          messages.map((m) => ({
            type: "put" as const,
            partition: `messages/ns/${workspace.key}`,
            key: m.id,
            value: m as unknown as Json,
          })),
        );
      }
    }
    const store = createStore(backend);
    const metrics = createMetrics({
      store,
      now: () => now,
      defs: new Map([
        [
          "ns",
          {} as NamespaceDef,
        ],
      ]),
    });
    const ctx = {
      requestId: "t",
    };
    await metrics.backfill(ctx);
    await metrics.backfill(ctx);
    await store.aggregates.backfillWorkspace("ns", "a");
    expect(await namespaceMetrics(store, "ns", 30, now)).toEqual(
      buildNamespaceMetrics(data(), 30, now),
    );
  });
});
