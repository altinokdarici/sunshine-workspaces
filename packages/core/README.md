# @workspaces/core

The Workspaces Service logic: namespaces, workspaces, messages, box lifecycle and storage. Transport-agnostic: functions take `ctx` and return a `Result` with typed errors.

## Boundaries

No HTTP or other transport concerns. No reading config or env; dependencies are passed in.
