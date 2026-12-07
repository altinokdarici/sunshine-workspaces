# @workspaces/server

HTTP server for the Workspaces Service. A thin Hono layer around `@workspaces/core`: routes, request validation, mapping core errors to problem+json. `src/main.ts` is the composition root: it reads config and wires dependencies.

## Config

- `WORKSPACES_PORT` (8080), `WORKSPACES_HOST` (127.0.0.1).
- `WORKSPACES_CONFIG` (`./workspaces.config.json`): namespaces file, see below.
- `WORKSPACES_BOX`: only used when there is no config file: `docker` (default) or `fake` (in-memory, no Docker needed) for the fallback `default` namespace.
- `WORKSPACES_STORE`: `sqlite` (default) or `memory` (lost on restart).
- `WORKSPACES_DB_PATH` (`./data/workspaces.db`): SQLite file; its directory is created if missing.
- `WORKSPACES_WEB_ROOT` (`apps/web/dist/public`): built web UI, served at `/`. Paths outside `/api` that match no file fall back to `index.html` for client routing.

## Namespaces config

Namespaces are declared in a JSON file and are read-only over the API (only `GET /namespaces` and `GET /namespaces/{ns}`). Copy `workspaces.config.example.json` from the repo root:

```json
{
  "namespaces": {
    "github": {
      "box": {
        "type": "docker",
        "image": "alpine:3"
      },
      "defaultTtl": "7d",
      "labels": {
        "team": "x"
      }
    }
  }
}
```

- Names match `^[a-z0-9][a-z0-9-]{0,62}$`; at least one is required.
- `box.type` picks the box package; the other `box` fields are that package's settings, validated by its exported schema. `docker`: `image` (required), `socketPath` (default `/var/run/docker.sock`). `fake`: `image` (optional). Namespaces on the same type and socket share one runtime.
- `defaultTtl` (default `P14D`): ISO 8601 duration or shorthand `7d`, `12h`, `30m`, `45s`; used when a workspace is created without `ttl`.
- `labels` (default `{}`).

The file is validated with zod at startup; any error stops the server with a message listing each problem. Without the file, the server runs one `default` namespace on Docker `alpine:3` (or the fake box with `WORKSPACES_BOX=fake`).

Creating a workspace in an undeclared namespace returns `404`. Each workspace stores the box settings it was created with, so delete uses the right runtime even after config changes. Workspaces of a namespace removed from config stay in the store and can still be read, updated and deleted by key, but not listed or created.

## Boundaries

No business logic. Anything beyond parsing a request and shaping a response belongs in core.
