# @workspaces/server

HTTP server for the Workspaces Service. A thin Hono layer around `@workspaces/core`: routes, request validation, mapping core errors to problem+json. `src/main.ts` is the composition root: it reads config and wires dependencies.

## Config

- `WORKSPACES_PORT` (8080), `WORKSPACES_HOST` (127.0.0.1).
- `WORKSPACES_BOX`: `docker` (default) or `fake` (in-memory, no Docker needed).
- `WORKSPACES_STORE`: `sqlite` (default) or `memory` (lost on restart).
- `WORKSPACES_DB_PATH` (`./data/workspaces.db`): SQLite file; its directory is created if missing.
- `WORKSPACES_WEB_ROOT` (`apps/web/dist/public`): built web UI, served at `/`. Paths outside `/api` that match no file fall back to `index.html` for client routing.
- `WORKSPACES_DEFAULT_IMAGE` (`alpine:3`): image used for workspaces created with image `default`.

## Boundaries

No business logic. Anything beyond parsing a request and shaping a response belongs in core.
