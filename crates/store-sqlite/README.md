# ws-store-sqlite

`sqlite_store(path)`: a `ws-store` `Backend` on SQLite via `rusqlite` (bundled SQLite, no system dependency). One table `kv(partition, key, value, etag)` with primary key `(partition, key)`; values are JSON text, etags random UUIDs, and each `batch` runs in a transaction. `path` may be `":memory:"`.

## Boundaries

Storage only. No domain types; core decides partitions and keys.
