import type {
  LifecycleEvent,
  Message,
  NamespaceMetrics,
  StatPair,
  TimelineSegment,
  WorkspaceMetrics,
} from "@workspaces/contract";
import type { Ctx } from "./ctx.js";
import { emptyLatency, mergeLatency } from "./latency.js";
import { timingsOf, wireMessage } from "./messages.js";
import { namespaceMetrics } from "./namespace-metrics.js";
import type { NamespaceDef } from "./namespaces.js";
import { err, ok, type Result } from "./result.js";
import type { Store, StoredWorkspace } from "./store.js";
import { addTokens, emptyTokens, mergeModels, mergeTools } from "./usage.js";

const ms = (iso: string) => Date.parse(iso);

/** Count, true median and max of the durations of successful `kind` events. */
export const statPair = (events: LifecycleEvent[], kind: LifecycleEvent["kind"]): StatPair => {
  const values = events
    .filter((e) => e.kind === kind && e.ok)
    .map((e) => e.durationMs)
    .sort((a, b) => a - b);
  if (!values.length) {
    return {
      count: 0,
    };
  }
  const mid = Math.floor(values.length / 2);
  const p50Ms =
    values.length % 2 ? (values[mid] ?? 0) : ((values[mid - 1] ?? 0) + (values[mid] ?? 0)) / 2;
  return {
    count: values.length,
    p50Ms,
    maxMs: values.at(-1) ?? 0,
  };
};

/**
 * Running vs hibernated segments of a box, from its successful lifecycle
 * events (oldest first). The box runs from its creation (or `createdAt` for
 * workspaces older than the lifecycle log) until a hibernate finishes, and is
 * hibernated until the next resume starts. The last segment is open.
 */
export const boxTimeline = (
  createdAt: string,
  events: LifecycleEvent[],
  messages: Pick<Message, "startedAt">[],
  now: Date,
): TimelineSegment[] => {
  const segments: TimelineSegment[] = [];
  let open:
    | {
        state: TimelineSegment["state"];
        from: string;
      }
    | undefined;
  const close = (to: string) => {
    if (!open) {
      return;
    }
    const end = Math.max(ms(to), ms(open.from));
    segments.push({
      state: open.state,
      from: open.from,
      to: new Date(end).toISOString(),
      durationMs: end - ms(open.from),
      messages: 0,
    });
    open = undefined;
  };
  for (const e of events) {
    if (!e.ok) {
      continue;
    }
    if (e.kind === "create") {
      close(e.startedAt);
      open = {
        state: "running",
        from: e.startedAt,
      };
    } else if (e.kind === "hibernate") {
      if (!open) {
        open = {
          state: "running",
          from: createdAt,
        };
      }
      close(e.finishedAt);
      open = {
        state: "hibernated",
        from: e.finishedAt,
      };
    } else {
      if (!open) {
        open = {
          state: "hibernated",
          from: createdAt,
        };
      }
      close(e.startedAt);
      open = {
        state: "running",
        from: e.startedAt,
      };
    }
  }
  if (!open && !segments.length) {
    open = {
      state: "running",
      from: createdAt,
    };
  }
  if (open) {
    const from = open.from;
    segments.push({
      state: open.state,
      from,
      durationMs: Math.max(0, now.getTime() - ms(from)),
      messages: 0,
    });
  }
  for (const m of messages) {
    if (!m.startedAt) {
      continue;
    }
    const at = ms(m.startedAt);
    const segment = segments.find(
      (s) => s.state === "running" && ms(s.from) <= at && (s.to === undefined || at <= ms(s.to)),
    );
    if (segment) {
      segment.messages++;
    }
  }
  return segments;
};

/** Aggregates a workspace's messages and lifecycle events. */
const buildWorkspaceMetrics = (
  workspace: {
    createdAt: string;
    state: string;
  },
  messages: Message[],
  events: LifecycleEvent[],
  now: Date,
): WorkspaceMetrics => {
  const totals: WorkspaceMetrics["totals"] = {
    messages: messages.length,
    done: 0,
    failed: 0,
    active: 0,
    metered: 0,
    aborted: 0,
    aic: 0,
    nanoAiu: 0,
    premiumRequests: 0,
    tokens: emptyTokens(),
    cacheHitRate: null,
    llmCalls: 0,
    userCalls: 0,
    agentCalls: 0,
    toolCalls: 0,
    toolFailures: 0,
    subagents: 0,
    errors: 0,
    activeMs: 0,
    wallMs: 0,
    queueMs: 0,
  };
  let llmLatency = emptyLatency();
  const models = [];
  const tools = [];
  const byMessage: WorkspaceMetrics["byMessage"] = [];
  for (const m of messages) {
    const timings = m.timings ?? timingsOf(m);
    if (m.status === "done") {
      totals.done++;
    } else if (m.status === "failed") {
      totals.failed++;
    } else {
      totals.active++;
    }
    totals.activeMs += timings.runMs ?? 0;
    totals.wallMs += timings.wallMs ?? 0;
    totals.queueMs += timings.queueMs ?? 0;
    const u = m.usage;
    if (u) {
      totals.metered++;
      totals.aborted += u.aborted ? 1 : 0;
      totals.nanoAiu += u.nanoAiu;
      totals.premiumRequests += u.premiumRequests;
      totals.tokens = addTokens(totals.tokens, u.tokens);
      totals.llmCalls += u.llm.calls;
      totals.userCalls += u.llm.userCalls;
      totals.agentCalls += u.llm.agentCalls;
      totals.toolCalls += u.toolCalls;
      totals.toolFailures += u.toolFailures;
      totals.subagents += u.subagents;
      totals.errors += u.errors;
      llmLatency = mergeLatency(llmLatency, u.llm.latency);
      models.push(...u.models);
      tools.push(...u.tools);
    }
    byMessage.push({
      id: m.id,
      text: m.text.slice(0, 120),
      status: m.status,
      createdAt: m.createdAt,
      ...(m.startedAt
        ? {
            startedAt: m.startedAt,
          }
        : {}),
      ...(m.finishedAt
        ? {
            finishedAt: m.finishedAt,
          }
        : {}),
      ...(m.error
        ? {
            error: m.error,
          }
        : {}),
      ...(u
        ? {
            usage: u,
          }
        : {}),
      timings,
    });
  }
  totals.aic = Math.round((totals.nanoAiu / 1e9) * 1e4) / 1e4;
  totals.premiumRequests = Math.round(totals.premiumRequests * 1e4) / 1e4;
  totals.cacheHitRate = totals.tokens.input
    ? Math.min(1, totals.tokens.cacheRead / totals.tokens.input)
    : null;

  const segments = boxTimeline(workspace.createdAt, events, messages, now);
  const sum = (state: TimelineSegment["state"]) =>
    segments.filter((s) => s.state === state).reduce((n, s) => n + s.durationMs, 0);
  return {
    totals,
    byMessage,
    byModel: mergeModels(models),
    byTool: mergeTools(tools),
    llmLatency,
    lifecycle: {
      state:
        workspace.state === "hibernated" || workspace.state === "resuming"
          ? "hibernated"
          : "running",
      events,
      segments,
      create: statPair(events, "create"),
      resume: statPair(events, "resume"),
      hibernate: statPair(events, "hibernate"),
      runningMs: sum("running"),
      hibernatedMs: sum("hibernated"),
    },
  };
};

const PAGE = 500;

export const createMetrics = ({
  store,
  now,
  defs,
}: {
  store: Store;
  now: () => Date;
  defs: ReadonlyMap<string, NamespaceDef>;
}) => ({
  /** Rolls up every workspace of a declared namespace over the last `days` days. */
  async namespace(_ctx: Ctx, namespace: string, days: number): Promise<Result<NamespaceMetrics>> {
    if (!defs.has(namespace)) {
      return err("NotFound", `Namespace '${namespace}' not found`);
    }
    return ok(await namespaceMetrics(store, namespace, days, now()));
  },

  /**
   * Counts the existing finished messages of every declared namespace whose
   * totals were never backfilled. Idempotent: each message counts once.
   */
  async backfill(_ctx: Ctx): Promise<Result<void>> {
    for (const namespace of defs.keys()) {
      if (await store.aggregates.backfilled(namespace)) {
        continue;
      }
      await store.aggregates.states(namespace);
      let after: string | undefined;
      for (;;) {
        const page: StoredWorkspace[] = await store.workspaces.list(namespace, {
          after,
          limit: PAGE,
        });
        for (const w of page) {
          await store.aggregates.backfillWorkspace(namespace, w.key);
        }
        after = page.at(-1)?.key;
        if (page.length < PAGE) {
          break;
        }
      }
      await store.aggregates.markBackfilled(namespace, now().toISOString());
    }
    return ok(undefined);
  },

  async get(_ctx: Ctx, namespace: string, key: string): Promise<Result<WorkspaceMetrics>> {
    const workspace = await store.workspaces.get(namespace, key);
    if (!workspace) {
      return err("NotFound", `Workspace '${key}' not found`);
    }
    const [messages, events] = await Promise.all([
      store.messages.list(namespace, key),
      store.lifecycle.list(namespace, key),
    ]);
    return ok(
      buildWorkspaceMetrics(
        workspace.value,
        messages.map((m) => wireMessage(m.value)),
        events,
        now(),
      ),
    );
  },
});
