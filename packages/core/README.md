# @workspaces/core

The Workspaces Service logic: namespaces, workspaces, messages, box lifecycle and storage. Transport-agnostic: functions take `ctx` and return a `Result` with typed errors.

Namespaces are passed in as `NamespaceDef`s (`createCore({ namespaces })`) and are read-only; there is no namespace storage. Each defines its box settings, `defaultTtl` and labels.

Each workspace owns a box, created and destroyed through the `BoxRuntime` returned by the injected `runtimeFor(boxSettings)` (defaults to one in-memory fake). The workspace record stores the box settings used at creation, and delete uses those.

Workspaces persist through `createStore(backend)` over a `@workspaces/store` `Backend` (defaults to the in-memory backend). Updates and deletes are conditional on the etag read, so concurrent writers get `Conflict` instead of lost updates. Partition: `workspaces/<namespace>` (key = workspace key).

## Boundaries

No HTTP or other transport concerns. No reading config or env; dependencies are passed in.
