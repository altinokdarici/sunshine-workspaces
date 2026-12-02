# @workspaces/server

HTTP server for the Workspaces Service. A thin Hono layer around `@workspaces/core`: routes, request validation, mapping core errors to problem+json. `src/main.ts` is the composition root: it reads config and wires dependencies.

## Boundaries

No business logic. Anything beyond parsing a request and shaping a response belongs in core.
