# @workspaces/store-sqlite

`createSqliteStore({ path })`: a `@workspaces/store` `Backend` on SQLite via the built-in `node:sqlite` (no native dependency). One table `kv(partition, key, value, etag)` with primary key `(partition, key)`; values are JSON text, etags random UUIDs, and each `batch` runs in a transaction. `path` may be `":memory:"`.

## Boundaries

Storage only. No domain types; core decides partitions and keys.
