import type { BoxRef, BoxSettings } from "@workspaces/box";
import type { LifecycleEvent, Message, Workspace, WorkspaceState } from "@workspaces/contract";
import { type Backend, isStoreConflict, type Json, type Op } from "@workspaces/store";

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

export type WorkspaceListOptions = {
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
  const remove = (partition: string, key: string, etag: string) =>
    attempt(
      backend.batch([
        {
          type: "delete",
          partition,
          key,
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
      if (after === undefined || row.key > after) {
        yield row.value as T;
      }
    }
  };

  return {
    workspaces: {
      get: (namespace, key) => read(workspacesOf(namespace), key),
      create: (namespace, workspace) => put(workspacesOf(namespace), workspace.key, workspace),
      update: (namespace, workspace, etag) =>
        put(workspacesOf(namespace), workspace.key, workspace, etag),
      delete: (namespace, key, etag) => remove(workspacesOf(namespace), key, etag),
      count: async (namespace) => {
        let n = 0;
        for await (const _ of backend.list(workspacesOf(namespace))) {
          n++;
        }
        return n;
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
      create: (namespace, key, message) => put(messagesOf(namespace, key), message.id, message),
      update: (namespace, key, message, etag) =>
        put(messagesOf(namespace, key), message.id, message, etag),
      get: (namespace, key, id) => read(messagesOf(namespace, key), id),
      list: async (namespace, key) => {
        const items: Versioned<StoredMessage>[] = [];
        for await (const row of backend.list(messagesOf(namespace, key))) {
          items.push({
            value: row.value as StoredMessage,
            etag: row.etag,
          });
        }
        return items;
      },
      deleteAll: (namespace, key) => clear(messagesOf(namespace, key)),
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
