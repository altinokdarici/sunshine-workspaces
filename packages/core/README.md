# @workspaces/core

The Workspaces Service logic: namespaces, workspaces, messages, box lifecycle and storage. Transport-agnostic: functions take `ctx` and return a `Result` with typed errors.

Each workspace owns a box, created and destroyed through the injected `BoxRuntime` (`@workspaces/box`; defaults to the in-memory fake).

Namespaces and workspaces persist through `createStore(backend)` over a `@workspaces/store` `Backend` (defaults to the in-memory backend). Updates and deletes are conditional on the etag read, so concurrent writers get `Conflict` instead of lost updates. Partitions: `namespaces` (key = name) and `workspaces/<namespace>` (key = workspace key).

## Boundaries

No HTTP or other transport concerns. No reading config or env; dependencies are passed in.
