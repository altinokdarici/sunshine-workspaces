import type { ModelUsage, TokenCounts, ToolUsage, WorkspaceState } from "@workspaces/contract";
import { type Backend, isStoreConflict, type Json, type Op } from "@workspaces/store";
import type { StoredMessage } from "./store.js";
import { addTokens, emptyTokens, mergeModels, mergeTools } from "./usage.js";

/**
 * Running totals of a namespace's finished messages, kept in partition
 * `nsmetrics/<namespace>` so the namespace metrics route never reads messages:
 *
 * - `day/<YYYY-MM-DD>`: a `DayBucket` per UTC day (of the message's `createdAt`).
 * - `wd/<YYYY-MM-DD>/<key>`: a `WorkspaceDay` per workspace and day.
 * - `errors`: the latest failed messages.
 * - `done/<key>/<id>`: marks a message as counted, so each counts exactly once.
 * - `meta`: written once the namespace's existing messages are backfilled.
 *
 * Backend batches are single-partition, so a message finishing writes an
 * outbox row (`~out/<id>`) in the same batch as the message, then applies it
 * here and deletes it. Outbox rows left by a crash are applied on the next
 * backfill or workspace delete.
 */

export type DayBucket = {
  messages: number;
  done: number;
  failed: number;
  metered: number;
  nanoAiu: number;
  premiumRequests: number;
  tokens: TokenCounts;
  llmCalls: number;
  toolCalls: number;
  toolFailures: number;
  errors: number;
  activeMs: number;
  /** Merged by name, not capped. */
  models: ModelUsage[];
  tools: ToolUsage[];
};

export type WorkspaceDay = {
  messages: number;
  failed: number;
  metered: number;
  nanoAiu: number;
  tokens: number;
  lastMessageAt: string;
};

export type RecentError = {
  key: string;
  messageId: string;
  at: string;
  createdAt: string;
  error: string;
};

export type StateCounts = Partial<Record<WorkspaceState, number>>;

const MAX_ERRORS = 20;
export const STATES_KEY = "~states";
export const OUTBOX_PREFIX = "~out/";
/** Keys of internal rows in workspace and message partitions start with this. */
export const isInternalKey = (key: string) => key.startsWith("~");

export const isFinished = (m: Pick<StoredMessage, "status">) =>
  m.status === "done" || m.status === "failed";

const metricsOf = (namespace: string) => `nsmetrics/${namespace}`;

const emptyDay = (): DayBucket => ({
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
});

const addToDay = (d: DayBucket, m: StoredMessage): DayBucket => {
  const u = m.usage;
  return {
    messages: d.messages + 1,
    done: d.done + (m.status === "done" ? 1 : 0),
    failed: d.failed + (m.status === "failed" ? 1 : 0),
    metered: d.metered + (u ? 1 : 0),
    nanoAiu: d.nanoAiu + (u?.nanoAiu ?? 0),
    premiumRequests: d.premiumRequests + (u?.premiumRequests ?? 0),
    tokens: u ? addTokens(d.tokens, u.tokens) : d.tokens,
    llmCalls: d.llmCalls + (u?.llm.calls ?? 0),
    toolCalls: d.toolCalls + (u?.toolCalls ?? 0),
    toolFailures: d.toolFailures + (u?.toolFailures ?? 0),
    errors: d.errors + (u?.errors ?? 0),
    activeMs:
      d.activeMs +
      (m.startedAt && m.finishedAt
        ? Math.max(0, Date.parse(m.finishedAt) - Date.parse(m.startedAt))
        : 0),
    models: u
      ? mergeModels(
          [
            ...d.models,
            ...u.models,
          ],
          Number.POSITIVE_INFINITY,
        )
      : d.models,
    tools: u
      ? mergeTools(
          [
            ...d.tools,
            ...u.tools,
          ],
          Number.POSITIVE_INFINITY,
        )
      : d.tools,
  };
};

const addToWorkspaceDay = (w: WorkspaceDay | undefined, m: StoredMessage): WorkspaceDay => ({
  messages: (w?.messages ?? 0) + 1,
  failed: (w?.failed ?? 0) + (m.status === "failed" ? 1 : 0),
  metered: (w?.metered ?? 0) + (m.usage ? 1 : 0),
  nanoAiu: (w?.nanoAiu ?? 0) + (m.usage?.nanoAiu ?? 0),
  tokens: (w?.tokens ?? 0) + (m.usage ? m.usage.tokens.input + m.usage.tokens.output : 0),
  lastMessageAt: w && w.lastMessageAt > m.createdAt ? w.lastMessageAt : m.createdAt,
});

const put = (partition: string, key: string, value: unknown, etag?: string): Op => ({
  type: "put",
  partition,
  key,
  value: value as Json,
  etag,
});

export const createAggregates = (backend: Backend) => {
  const get = async <T>(partition: string, key: string) =>
    (await backend.get(partition, key)) as
      | {
          value: T;
          etag: string;
        }
      | undefined;

  /** Adds a finished message to its namespace's totals, at most once. */
  const apply = async (namespace: string, key: string, m: StoredMessage) => {
    const partition = metricsOf(namespace);
    const marker = `done/${key}/${m.id}`;
    const date = m.createdAt.slice(0, 10);
    for (;;) {
      if (await backend.get(partition, marker)) {
        return;
      }
      const [day, wd, errors] = await Promise.all([
        get<DayBucket>(partition, `day/${date}`),
        get<WorkspaceDay>(partition, `wd/${date}/${key}`),
        get<{
          items: RecentError[];
        }>(partition, "errors"),
      ]);
      const ops = [
        put(partition, marker, true),
        put(partition, `day/${date}`, addToDay(day?.value ?? emptyDay(), m), day?.etag),
        put(partition, `wd/${date}/${key}`, addToWorkspaceDay(wd?.value, m), wd?.etag),
      ];
      if (m.status === "failed") {
        const items = [
          ...(errors?.value.items ?? []),
          {
            key,
            messageId: m.id,
            at: m.finishedAt ?? m.createdAt,
            createdAt: m.createdAt,
            error: (m.error ?? "failed").slice(0, 300),
          },
        ]
          .sort((a, b) => b.at.localeCompare(a.at))
          .slice(0, MAX_ERRORS);
        ops.push(
          put(
            partition,
            "errors",
            {
              items,
            },
            errors?.etag,
          ),
        );
      }
      try {
        await backend.batch(ops);
        return;
      } catch (e) {
        if (!isStoreConflict(e)) {
          throw e;
        }
      }
    }
  };

  /** Applies and removes every outbox row of a workspace's message partition. */
  const drain = async (namespace: string, key: string, partition: string) => {
    for await (const row of backend.list(partition, OUTBOX_PREFIX)) {
      await apply(namespace, key, row.value as unknown as StoredMessage);
      await backend
        .batch([
          {
            type: "delete",
            partition,
            key: row.key,
            etag: row.etag,
          },
        ])
        .catch((e) => {
          if (!isStoreConflict(e)) {
            throw e;
          }
        });
    }
  };

  return {
    apply,
    drain,
    /** Whether the namespace's existing messages were backfilled. */
    backfilled: async (namespace: string) =>
      Boolean(await backend.get(metricsOf(namespace), "meta")),
    markBackfilled: async (namespace: string, at: string) => {
      try {
        await backend.batch([
          put(metricsOf(namespace), "meta", {
            backfilledAt: at,
          }),
        ]);
      } catch (e) {
        if (!isStoreConflict(e)) {
          throw e;
        }
      }
    },
    /** Day buckets and workspace-days for `dates`, plus the recent errors. */
    read: async (namespace: string, dates: string[]) => {
      const partition = metricsOf(namespace);
      const days = await Promise.all(
        dates.map(async (date) => (await get<DayBucket>(partition, `day/${date}`))?.value),
      );
      const workspaceDays: (WorkspaceDay & {
        key: string;
        date: string;
      })[] = [];
      for (const date of dates) {
        const prefix = `wd/${date}/`;
        for await (const row of backend.list(partition, prefix)) {
          workspaceDays.push({
            ...(row.value as unknown as WorkspaceDay),
            key: row.key.slice(prefix.length),
            date,
          });
        }
      }
      const errors =
        (
          await get<{
            items: RecentError[];
          }>(partition, "errors")
        )?.value.items ?? [];
      return {
        days,
        workspaceDays,
        errors,
      };
    },
  };
};
