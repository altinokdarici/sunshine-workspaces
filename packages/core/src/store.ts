import type { BoxRef, BoxSettings } from "@workspaces/box";
import type { LifecycleEvent, Message, Workspace, WorkspaceState } from "@workspaces/contract";
import { type Backend, isStoreConflict, type Json, type Op } from "@workspaces/store";
import {
  createAggregates,
  isFinished,
  isInternalKey,
  OUTBOX_PREFIX,
  STATES_KEY,
  type StateCounts,
} from "./aggregates.js";

/** Internal record: the wire `Workspace` plus fields never sent to clients. */
export type StoredWorkspace = Workspace & {
  boxRef: BoxRef;
  /**
   * Box settings resolved from the namespace at creation, so the box is
   * destroyed with the runtime that made it even if config changes later.
   * Missing on records written before namespaces moved to config.
   */
  box?: BoxSettings;
  /** sha256 (hex) of the box token the agent host authenticates with. */
  tokenHash?: string;
  /** When `state` last changed; the reaper retries transitions stuck too long. */
  stateSince?: string;
};

/** Internal record: the wire `Message` plus fields never sent to clients. */
export type StoredMessage = Message & {
  /** Session-log line count when the message was claimed; its turn marker is at or after it. */
  sessionOffset?: number;
};

/** A record with the etag it was read at, for conditional writes. */
export type Versioned<T> = {
  value: T;
  etag: string;
};

type WorkspaceListOptions = {
  after?: string | undefined;
  limit: number;
  state?: WorkspaceState | undefined;
  prefix?: string | undefined;
  labels?: Record<string, string> | undefined;
};

/**
 * Writes return `false` when a precondition fails: `create` when the record
 * exists, `update`/`delete` when the record changed since it was read.
 */
export type Store = {
  workspaces: {
    get(namespace: string, key: string): Promise<Versioned<StoredWorkspace> | undefined>;
    create(namespace: string, workspace: StoredWorkspace): Promise<boolean>;
    update(namespace: string, workspace: StoredWorkspace, etag: string): Promise<boolean>;
    delete(namespace: string, key: string, etag: string): Promise<boolean>;
    count(namespace: string): Promise<number>;
    /**
     * Index rows of workspaces whose `expiresAt` is at or before `at`, oldest
     * first. Rows may be stale (the record moved on); callers re-read the record.
     */
    expired(namespace: string, at: string, limit: number): Promise<ExpiryRow[]>;
    /** Removes one index row, e.g. a stale one. */
    dropExpiry(namespace: string, row: ExpiryRow): Promise<void>;
    /** Indexes workspaces written before the expiry index existed; a no-op once done. */
    backfillExpiry(namespace: string): Promise<void>;
    /** Workspaces sorted by key, starting after `after`, matching every filter. */
    list(namespace: string, options: WorkspaceListOptions): Promise<StoredWorkspace[]>;
  };
  /** One partition per workspace; ids sort in creation order. */
  messages: {
    create(namespace: string, key: string, message: StoredMessage): Promise<boolean>;
    update(namespace: string, key: string, message: StoredMessage, etag: string): Promise<boolean>;
    get(namespace: string, key: string, id: string): Promise<Versioned<StoredMessage> | undefined>;
    /** All messages of a workspace, oldest first, with their etags. */
    list(namespace: string, key: string): Promise<Versioned<StoredMessage>[]>;
    deleteAll(namespace: string, key: string): Promise<void>;
  };
  /** Running per-namespace totals, maintained by the writes above. */
  aggregates: ReturnType<typeof createAggregates> & {
    /** Workspace count per state, from a counter kept with every workspace write. */
    states(namespace: string): Promise<StateCounts>;
    /** Applies any finished messages of a workspace not yet counted. */
    backfillWorkspace(namespace: string, key: string): Promise<void>;
  };
  /** Append-only redacted session log, one partition per workspace. Offsets count lines. */
  session: {
    append(namespace: string, key: string, lines: string[]): Promise<void>;
    read(
      namespace: string,
      key: string,
      offset: number,
      maxBytes: number,
    ): Promise<{
      lines: string[];
      nextOffset: number;
      more: boolean;
    }>;
    /** Number of lines in the log. */
    count(namespace: string, key: string): Promise<number>;
    deleteAll(namespace: string, key: string): Promise<void>;
  };
  /** Box lifecycle events, one partition per workspace; ids sort in time order. */
  lifecycle: {
    append(namespace: string, key: string, event: LifecycleEvent): Promise<void>;
    /** Oldest first. */
    list(namespace: string, key: string): Promise<LifecycleEvent[]>;
    deleteAll(namespace: string, key: string): Promise<void>;
  };
};

/** An entry of the per-namespace expiry index. */
type ExpiryRow = {
  key: string;
  expiresAt: string;
};

/**
 * The expiry index lives in the workspace partition (batches are single
 * partition) under internal keys that sort by time: ISO timestamps sort
 * lexicographically.
 */
const EXPIRY_PREFIX = "~exp/";
const EXPIRY_DONE_KEY = "~expiry-backfilled";
const expiryKey = ({ expiresAt, key }: ExpiryRow) => `${EXPIRY_PREFIX}${expiresAt}/${key}`;

const workspacesOf = (namespace: string) => `workspaces/${namespace}`;
const messagesOf = (namespace: string, key: string) => `messages/${namespace}/${key}`;
const sessionOf = (namespace: string, key: string) => `session/${namespace}/${key}`;
const lifecycleOf = (namespace: string, key: string) => `lifecycle/${namespace}/${key}`;
const chunkKey = (start: number) => `c${start.toString().padStart(12, "0")}`;

type Chunk = {
  start: number;
  lines: string[];
};

/** Persists workspaces in a key-value `Backend`. */
export const createStore = (backend: Backend): Store => {
  const attempt = async (write: Promise<void>) => {
    try {
      await write;
      return true;
    } catch (e) {
      if (isStoreConflict(e)) {
        return false;
      }
      throw e;
    }
  };
  const read = async <T>(partition: string, key: string) =>
    (await backend.get(partition, key)) as Versioned<T> | undefined;
  const put = (partition: string, key: string, value: unknown, etag?: string) =>
    attempt(
      backend.batch([
        {
          type: "put",
          partition,
          key,
          value: value as Json,
          etag,
        },
      ]),
    );
  const clear = async (partition: string) => {
    const ops: Op[] = [];
    for await (const row of backend.list(partition)) {
      ops.push({
        type: "delete",
        partition,
        key: row.key,
      });
    }
    await backend.batch(ops);
  };
  const scan = async function* <T>(partition: string, after?: string, prefix?: string) {
    for await (const row of backend.list(partition, prefix)) {
      if (!isInternalKey(row.key) && (after === undefined || row.key > after)) {
        yield row.value as T;
      }
    }
  };

  const aggregates = createAggregates(backend);

  const countStates = async (namespace: string) => {
    const counts: StateCounts = {};
    for await (const w of scan<StoredWorkspace>(workspacesOf(namespace))) {
      counts[w.state] = (counts[w.state] ?? 0) + 1;
    }
    return counts;
  };
  /** The state counter, created from a scan the first time it is needed. */
  const statesRow = async (namespace: string): Promise<Versioned<StateCounts>> => {
    for (;;) {
      const row = await read<StateCounts>(workspacesOf(namespace), STATES_KEY);
      if (row) {
        return row;
      }
      await put(workspacesOf(namespace), STATES_KEY, await countStates(namespace));
    }
  };
  const states = async (namespace: string) => (await statesRow(namespace)).value;

  /**
   * Writes a workspace and its state counter in one batch. `plan` checks the
   * workspace precondition (returning false when it fails) and says how the
   * state changes; a conflict on the counter alone is retried.
   */
  const writeWorkspace = async (
    namespace: string,
    plan: () => Promise<
      | false
      | {
          ops: Op[];
          from?: WorkspaceState;
          to?: WorkspaceState;
        }
    >,
  ) => {
    for (;;) {
      const counter = await statesRow(namespace);
      const step = await plan();
      if (!step) {
        return false;
      }
      const ops = [
        ...step.ops,
      ];
      if (step.from !== step.to) {
        const next = {
          ...counter.value,
        };
        if (step.from) {
          next[step.from] = Math.max(0, (next[step.from] ?? 0) - 1);
        }
        if (step.to) {
          next[step.to] = (next[step.to] ?? 0) + 1;
        }
        ops.push({
          type: "put",
          partition: workspacesOf(namespace),
          key: STATES_KEY,
          value: next as Json,
          etag: counter.etag,
        });
      }
      if (await attempt(backend.batch(ops))) {
        return true;
      }
    }
  };

  /**
   * Writes a message. When it becomes finished, an outbox row is written in
   * the same batch, then applied to the namespace's totals.
   */
  const writeMessage = async (
    namespace: string,
    key: string,
    message: StoredMessage,
    etag: string | undefined,
  ) => {
    const partition = messagesOf(namespace, key);
    let wasFinished = false;
    if (etag !== undefined) {
      const current = await read<StoredMessage>(partition, message.id);
      if (current?.etag !== etag) {
        return false;
      }
      wasFinished = isFinished(current.value);
    }
    const ops: Op[] = [
      {
        type: "put",
        partition,
        key: message.id,
        value: message as unknown as Json,
        etag,
      },
    ];
    const finishing = !wasFinished && isFinished(message);
    if (finishing) {
      ops.push({
        type: "put",
        partition,
        key: `${OUTBOX_PREFIX}${message.id}`,
        value: message as unknown as Json,
      });
    }
    if (!(await attempt(backend.batch(ops)))) {
      return false;
    }
    if (finishing) {
      await aggregates.drain(namespace, key, partition);
    }
    return true;
  };

  /** Ops that move a workspace's index row from `before` to `after` (either may be absent). */
  const indexOps = async (
    namespace: string,
    before: StoredWorkspace | undefined,
    after: StoredWorkspace | undefined,
  ): Promise<Op[]> => {
    if (before?.expiresAt === after?.expiresAt) {
      return [];
    }
    const partition = workspacesOf(namespace);
    const ops: Op[] = [];
    if (before) {
      ops.push({
        type: "delete",
        partition,
        key: expiryKey(before),
      });
    }
    if (after) {
      const key = expiryKey(after);
      // The row may already exist (backfill); overwrite it under its etag.
      const existing = await backend.get(partition, key);
      ops.push({
        type: "put",
        partition,
        key,
        value: {
          key: after.key,
          expiresAt: after.expiresAt,
        },
        etag: existing?.etag,
      });
    }
    return ops;
  };

  return {
    workspaces: {
      get: (namespace, key) => read(workspacesOf(namespace), key),
      create: (namespace, workspace) =>
        writeWorkspace(namespace, async () => {
          if (await backend.get(workspacesOf(namespace), workspace.key)) {
            return false;
          }
          return {
            ops: [
              {
                type: "put",
                partition: workspacesOf(namespace),
                key: workspace.key,
                value: workspace as unknown as Json,
              },
              ...(await indexOps(namespace, undefined, workspace)),
            ],
            to: workspace.state,
          };
        }),
      update: (namespace, workspace, etag) =>
        writeWorkspace(namespace, async () => {
          const current = await read<StoredWorkspace>(workspacesOf(namespace), workspace.key);
          if (current?.etag !== etag) {
            return false;
          }
          return {
            ops: [
              {
                type: "put",
                partition: workspacesOf(namespace),
                key: workspace.key,
                value: workspace as unknown as Json,
                etag,
              },
              ...(await indexOps(namespace, current.value, workspace)),
            ],
            from: current.value.state,
            to: workspace.state,
          };
        }),
      delete: (namespace, key, etag) =>
        writeWorkspace(namespace, async () => {
          const current = await read<StoredWorkspace>(workspacesOf(namespace), key);
          if (current?.etag !== etag) {
            return false;
          }
          return {
            ops: [
              {
                type: "delete",
                partition: workspacesOf(namespace),
                key,
                etag,
              },
              ...(await indexOps(namespace, current.value, undefined)),
            ],
            from: current.value.state,
          };
        }),
      count: async (namespace) =>
        Object.values(await states(namespace)).reduce((sum, n) => sum + (n ?? 0), 0),
      expired: async (namespace, at, limit) => {
        const rows: ExpiryRow[] = [];
        for await (const row of backend.list(workspacesOf(namespace), EXPIRY_PREFIX)) {
          const value = row.value as ExpiryRow;
          if (rows.length >= limit || value.expiresAt > at) {
            break;
          }
          rows.push(value);
        }
        return rows;
      },
      dropExpiry: async (namespace, row) => {
        await backend.batch([
          {
            type: "delete",
            partition: workspacesOf(namespace),
            key: expiryKey(row),
          },
        ]);
      },
      backfillExpiry: async (namespace) => {
        const partition = workspacesOf(namespace);
        if (await backend.get(partition, EXPIRY_DONE_KEY)) {
          return;
        }
        for await (const w of scan<StoredWorkspace>(partition)) {
          // Overwrites are harmless; a row left stale by a concurrent write is dropped by the sweep.
          const existing = await backend.get(partition, expiryKey(w));
          await attempt(
            backend.batch([
              {
                type: "put",
                partition,
                key: expiryKey(w),
                value: {
                  key: w.key,
                  expiresAt: w.expiresAt,
                },
                etag: existing?.etag,
              },
            ]),
          );
        }
        await put(partition, EXPIRY_DONE_KEY, true);
      },
      list: async (namespace, { after, limit, state, prefix, labels = {} }) => {
        const items: StoredWorkspace[] = [];
        for await (const w of scan<StoredWorkspace>(workspacesOf(namespace), after, prefix)) {
          if (items.length >= limit) {
            break;
          }
          if (
            (state === undefined || w.state === state) &&
            Object.entries(labels).every(([name, value]) => w.labels[name] === value)
          ) {
            items.push(w);
          }
        }
        return items;
      },
    },
    messages: {
      create: (namespace, key, message) => writeMessage(namespace, key, message, undefined),
      update: (namespace, key, message, etag) => writeMessage(namespace, key, message, etag),
      get: (namespace, key, id) => read(messagesOf(namespace, key), id),
      list: async (namespace, key) => {
        const items: Versioned<StoredMessage>[] = [];
        for await (const row of backend.list(messagesOf(namespace, key))) {
          if (isInternalKey(row.key)) {
            continue;
          }
          items.push({
            value: row.value as StoredMessage,
            etag: row.etag,
          });
        }
        return items;
      },
      deleteAll: async (namespace, key) => {
        await aggregates.drain(namespace, key, messagesOf(namespace, key));
        await clear(messagesOf(namespace, key));
      },
    },
    aggregates: {
      ...aggregates,
      states,
      backfillWorkspace: async (namespace, key) => {
        const partition = messagesOf(namespace, key);
        await aggregates.drain(namespace, key, partition);
        for await (const row of backend.list(partition)) {
          const m = row.value as unknown as StoredMessage;
          if (!isInternalKey(row.key) && isFinished(m)) {
            await aggregates.apply(namespace, key, m);
          }
        }
      },
    },
    session: {
      append: async (namespace, key, lines) => {
        if (!lines.length) {
          return;
        }
        const partition = sessionOf(namespace, key);
        for (;;) {
          const meta = await read<{
            count: number;
          }>(partition, "meta");
          const start = meta?.value.count ?? 0;
          const chunk: Chunk = {
            start,
            lines,
          };
          const written = await attempt(
            backend.batch([
              {
                type: "put",
                partition,
                key: "meta",
                value: {
                  count: start + lines.length,
                },
                etag: meta?.etag,
              },
              {
                type: "put",
                partition,
                key: chunkKey(start),
                value: chunk as unknown as Json,
              },
            ]),
          );
          if (written) {
            return;
          }
        }
      },
      read: async (namespace, key, offset, maxBytes) => {
        const lines: string[] = [];
        let bytes = 0;
        let next = offset;
        for await (const row of backend.list(sessionOf(namespace, key), "c")) {
          const chunk = row.value as unknown as Chunk;
          for (let i = Math.max(0, offset - chunk.start); i < chunk.lines.length; i++) {
            const line = chunk.lines[i] ?? "";
            if (lines.length && bytes + line.length > maxBytes) {
              return {
                lines,
                nextOffset: next,
                more: true,
              };
            }
            lines.push(line);
            bytes += line.length;
            next = chunk.start + i + 1;
          }
        }
        return {
          lines,
          nextOffset: next,
          more: false,
        };
      },
      count: async (namespace, key) =>
        (
          await read<{
            count: number;
          }>(sessionOf(namespace, key), "meta")
        )?.value.count ?? 0,
      deleteAll: (namespace, key) => clear(sessionOf(namespace, key)),
    },
    lifecycle: {
      append: async (namespace, key, event) => {
        await put(lifecycleOf(namespace, key), event.id, event);
      },
      list: async (namespace, key) => {
        const items: LifecycleEvent[] = [];
        for await (const event of scan<LifecycleEvent>(lifecycleOf(namespace, key))) {
          items.push(event);
        }
        return items;
      },
      deleteAll: (namespace, key) => clear(lifecycleOf(namespace, key)),
    },
  };
};
