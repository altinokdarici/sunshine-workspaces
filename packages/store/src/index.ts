export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | {
      [key: string]: Json;
    };

export type Entry = {
  value: Json;
  etag: string;
};

export type Row = Entry & {
  key: string;
};

/**
 * `put` without `etag` creates the row only if it is absent.
 * `put` with `etag` replaces the row only if its current etag matches.
 * `delete` without `etag` removes the row if present; with `etag` it requires a match.
 */
export type Op =
  | {
      type: "put";
      partition: string;
      key: string;
      value: Json;
      etag?: string | undefined;
    }
  | {
      type: "delete";
      partition: string;
      key: string;
      etag?: string | undefined;
    };

/**
 * A small partitioned key-value store with optimistic concurrency.
 *
 * `batch` is atomic: every op applies or none do. All ops in one batch must
 * target the same partition (backends may reject mixed partitions).
 */
export type Backend = {
  get(partition: string, key: string): Promise<Entry | undefined>;
  /** Applies all ops atomically; throws `StoreConflict` if any precondition fails. */
  batch(ops: Op[]): Promise<void>;
  /** Rows whose key starts with `keyPrefix`, ordered by key. */
  list(partition: string, keyPrefix?: string): AsyncIterable<Row>;
  close?(): Promise<void>;
};

export type StoreConflict = Error & {
  name: "StoreConflict";
};

export const storeConflict = (message: string): StoreConflict => {
  const error = new Error(message) as StoreConflict;
  error.name = "StoreConflict";
  return error;
};

export const isStoreConflict = (e: unknown): e is StoreConflict =>
  e instanceof Error && e.name === "StoreConflict";

export const singlePartition = (ops: Op[]): string | undefined => {
  const partition = ops[0]?.partition;
  if (ops.some((op) => op.partition !== partition)) {
    throw new Error("A batch must target a single partition");
  }
  return partition;
};

const copy = (value: Json): Json => structuredClone(value);

export const createMemoryStore = (): Backend => {
  const partitions = new Map<string, Map<string, Entry>>();
  let version = 0;
  const rows = (partition: string) => {
    let p = partitions.get(partition);
    if (!p) {
      p = new Map();
      partitions.set(partition, p);
    }
    return p;
  };

  return {
    async get(partition, key) {
      const entry = partitions.get(partition)?.get(key);
      return (
        entry && {
          value: copy(entry.value),
          etag: entry.etag,
        }
      );
    },

    async batch(ops) {
      const partition = singlePartition(ops);
      if (partition === undefined) {
        return;
      }
      const next = new Map(rows(partition));
      for (const op of ops) {
        const current = next.get(op.key);
        if (op.type === "put") {
          if (op.etag === undefined ? current : current?.etag !== op.etag) {
            throw storeConflict(`Precondition failed for '${op.key}'`);
          }
          next.set(op.key, {
            value: copy(op.value),
            etag: String(++version),
          });
        } else {
          if (op.etag !== undefined && current?.etag !== op.etag) {
            throw storeConflict(`Precondition failed for '${op.key}'`);
          }
          next.delete(op.key);
        }
      }
      partitions.set(partition, next);
    },

    async *list(partition, keyPrefix = "") {
      const entries = [
        ...(partitions.get(partition) ?? []),
      ]
        .filter(([key]) => key.startsWith(keyPrefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      for (const [key, entry] of entries) {
        yield {
          key,
          value: copy(entry.value),
          etag: entry.etag,
        };
      }
    },
  };
};
