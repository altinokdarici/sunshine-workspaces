import { DatabaseSync } from "node:sqlite";
import { type Backend, type Json, singlePartition, storeConflict } from "@workspaces/store";

export type SqliteStoreOptions = {
  /** File path, or ":memory:". */
  path: string;
};

type RowRecord = {
  key: string;
  value: string;
  etag: string;
};

export const createSqliteStore = ({ path }: SqliteStoreOptions): Backend => {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS kv (
      partition TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      etag TEXT NOT NULL,
      PRIMARY KEY (partition, key)
    ) WITHOUT ROWID;
  `);
  const select = db.prepare("SELECT value, etag FROM kv WHERE partition = ? AND key = ?");
  const insert = db.prepare("INSERT INTO kv (partition, key, value, etag) VALUES (?, ?, ?, ?)");
  const replace = db.prepare(
    "UPDATE kv SET value = ?, etag = ? WHERE partition = ? AND key = ? AND etag = ?",
  );
  const remove = db.prepare("DELETE FROM kv WHERE partition = ? AND key = ?");
  const removeIf = db.prepare("DELETE FROM kv WHERE partition = ? AND key = ? AND etag = ?");
  const list = db.prepare(
    "SELECT key, value, etag FROM kv WHERE partition = ? AND substr(key, 1, ?) = ? ORDER BY key",
  );
  const newEtag = () => crypto.randomUUID();

  return {
    async get(partition, key) {
      const row = select.get(partition, key) as Omit<RowRecord, "key"> | undefined;
      return (
        row && {
          value: JSON.parse(row.value) as Json,
          etag: row.etag,
        }
      );
    },

    async batch(ops) {
      if (singlePartition(ops) === undefined) {
        return;
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const op of ops) {
          if (op.type === "put") {
            const value = JSON.stringify(op.value);
            if (op.etag === undefined) {
              if (select.get(op.partition, op.key)) {
                throw storeConflict(`Precondition failed for '${op.key}'`);
              }
              insert.run(op.partition, op.key, value, newEtag());
            } else if (replace.run(value, newEtag(), op.partition, op.key, op.etag).changes === 0) {
              throw storeConflict(`Precondition failed for '${op.key}'`);
            }
          } else if (op.etag === undefined) {
            remove.run(op.partition, op.key);
          } else if (removeIf.run(op.partition, op.key, op.etag).changes === 0) {
            throw storeConflict(`Precondition failed for '${op.key}'`);
          }
        }
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    async *list(partition, keyPrefix = "") {
      const rows = list.all(partition, keyPrefix.length, keyPrefix) as RowRecord[];
      for (const row of rows) {
        yield {
          key: row.key,
          value: JSON.parse(row.value) as Json,
          etag: row.etag,
        };
      }
    },

    async close() {
      db.close();
    },
  };
};
