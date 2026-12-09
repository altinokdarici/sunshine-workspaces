# ws-store

The persistence interface: a small partitioned key-value `Backend` with optimistic concurrency.

- `get(partition, key)` → `{ value, etag }` or `undefined`.
- `batch(ops)` applies puts and deletes atomically. A `put` without `etag` creates only if absent; with `etag` it replaces only on match. A `delete` with `etag` requires a match. Any failed precondition returns `StoreError::Conflict` and nothing is applied. All ops in a batch must target one partition.
- `list(partition, keyPrefix)` yields rows ordered by key.

Also ships `memory_store()` (deep-copies values, monotonic etags) and the `contract` module (`ws_store::contract`), a test suite every backend must pass (run against the in-memory and SQLite backends).

## Boundaries

Interface, in-memory backend and contract tests only. No I/O, no domain types, no dependency on other workspace packages.
