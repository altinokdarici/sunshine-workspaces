# Workspaces Service: internal architecture

How the Workspaces Service is built inside. For the components around it, see
[architecture.md](architecture.md). For the public API, see
[workspaces-api.md](workspaces-api.md).

![Workspaces Service internals](img/workspaces-internal.svg)

## Layers

- **Transports** are thin adapters. Each one turns a request into a `ctx` and
  a core call, then maps the result back.
  - **HTTP `/api/v1`**: routes and problem+json errors (OpenAPI spec
    generation is planned). It also serves the Web UI.
  - **MCP** (planned): each tool calls the core directly.
  - **Later**: gRPC, or in-process calls for tests and the single executable.
- **Core API**: plain TypeScript functions such as
  `createWorkspace(ctx, key, input)` and `postMessage(ctx, key, msg)`. They
  validate input with zod, scope everything to `ctx.namespace` and return
  typed errors (`NotFound`, `Conflict`, …). The core knows nothing about HTTP.
- **Domain**: Namespaces (declared in config, read-only), Workspaces and
  the per-workspace Inbox (planned).
- **Runtime** (Orchestrator and Agent channel are planned; the Reaper fails
  lost messages today):
  - **Orchestrator**: one loop per workspace with a single owner (a lease):
    wake the box, deliver the message, collect the output, and hibernate when
    idle.
  - **Reaper**: a periodic sweep. It expires TTLs, hibernates boxes left
    idle, deletes orphaned boxes and retries workspaces stuck in a
    transition.
  - **Box runtimes**: today `create`, `exec` and `destroy` through the
    `BoxRuntime` interface, one runtime per box type (Docker, fake), picked by
    the box settings stored on each workspace. Rehydrate and hibernate are
    planned.
  - **Agent channel**: talks to the Agent Host inside the box.
- **Store interface**: records, inbox and leases. Core maps records onto a
  small key-value `Backend` (`@workspaces/store`): `get`, atomic
  single-partition `batch` of puts/deletes with etag preconditions
  (`StoreConflict` on failure), and ordered prefix `list`. SQLite
  (`@workspaces/store-sqlite`) and in-memory backends are implemented; hosted
  backends (e.g. Postgres, Cosmos DB) are future work. Every backend must pass
  the shared contract suite. Workspaces and their messages are stored (partition
  `messages/<ns>/<key>`); namespaces come from config.
- **Telemetry** (planned): OpenTelemetry traces, metrics and logs.

## Call context

Each transport builds a `ctx` per request and passes it into every core call:

```ts
type Ctx = {
  requestId: string;      // tracing and logs
  signal?: AbortSignal;   // cancel when the client disconnects
};
```

There is no auth for now. When auth is added, a `principal` field joins
`ctx` and the core function signatures don't change.

## Composition

`apps/server/src/main.ts` is the only place that reads config and env. It
builds everything once per process and passes each part only what it needs:

```ts
const namespaces = loadNamespaces();            // WORKSPACES_CONFIG, validated with zod
const runtimeFor = (box) => ...;                // one runtime per box type (and Docker socket)
const core = createCore({ namespaces, runtimeFor, store: createStore(openBackend()) });
serve(createApp(core));
```

- `core` is created once per process and shared by all requests. Only `ctx`
  is per request.
- Per-workspace state lives in the store, not in memory, so more processes
  can run side by side later.
- Modules are factory functions returning plain objects, not classes.
  Interfaces are TypeScript types, and test fakes are object literals.

## Internal API (agent host)

Boxes call `/internal/v1/namespaces/{ns}/workspaces/{key}/…` with
`Authorization: Bearer <box token>`:

- `GET messages/next?wait=<0..30 s>` claims the oldest queued message (an etag
  CAS sets it to `running`) and returns it, or `204` on timeout. If a message
  is already running it is returned again, so there is at most one running
  message per workspace.
- `POST events` with `{offset, lines[]}` appends new complete lines of
  Copilot's `events.jsonl` (`offset` is the box's byte offset, informational).
  Each line is redacted before it is stored: `hook.*`, `session.binary_asset`
  and `system.message` are dropped; opaque keys (`encryptedContent`,
  `reasoningOpaque`, `signature`, …) are stripped; GitHub tokens, JWTs,
  bearer/basic values and `sig=` are masked; strings cap at 32 KiB, depth at
  32, and a line over 1 MiB becomes `{type, id, data:{truncated:true}}`.
  Lines of type `workspaces.turn` from the box are rejected: the service itself
  appends `{type:"workspaces.turn", messageId, ts}` when it claims a message,
  so every turn's events follow its marker.
- `POST messages/{id}/heartbeat` (every 30 s while a turn runs) sets the
  message's `heartbeatAt` (claiming sets it too); `409` if it is not running.
- `POST messages/{id}/result` with `{answer}` or `{error}` marks it `done` or
  `failed`. Posting the same result again returns `200` (the host retries
  after a lost reply); any other result for a finished message, e.g. one
  already failed as lost, returns `409`.

## Re-attach after a restart

The agent host is the box's main process, so if it dies its agent dies too.
Nothing about a turn is kept in service memory; it is all in the store.

- **Lost turns.** The reaper's `sweepLostMessages` fails every running message
  whose `heartbeatAt` (or `startedAt`) is older than 2 minutes with
  `lost: the agent stopped responding`. It runs once at server start, then
  every 30 s (`WORKSPACES_REAPER_INTERVAL_MS`, `WORKSPACES_LOST_AFTER_MS`). It
  only scans namespaces in config, and every write is an etag CAS, so many
  processes can sweep at once.
- **Agent host restart.** The host writes `/work/.ws/current.json`
  (`{messageId}`) before it starts a turn and removes it once the result is
  posted. When `messages/next` re-delivers that same running message after a
  restart, the agent for it is gone, so the host ships any remaining events and
  posts `lost: the agent host restarted during the turn` instead of running
  the prompt again, then carries on. The events offset (`/work/.ws/events-offset`)
  is on disk too, so shipping resumes where it stopped. A restart between the
  claim and writing `current.json` re-runs the prompt.
- **Service restart.** The host's long-poll, events and result posts retry
  with backoff (up to 30 s) until the service answers, so a turn that finishes
  while the service is down is reported when it comes back. Heartbeats missed
  in the meantime only matter if the outage outlasts the 2-minute window; then
  the late result gets `409`, which the host logs and drops.

The box token is 32 random bytes made at workspace create. Only its sha256 is
stored on the workspace record. A token only authorizes its own workspace;
anything else gets `401`. The token reaches the box as env through
`BoxRuntime.create({ env })`, with `WORKSPACES_URL` (from
`WORKSPACES_INTERNAL_URL`) and `WORKSPACES_WORKSPACE`.

## Configuration

Namespaces are declared in a JSON file (`WORKSPACES_CONFIG`, default
`./workspaces.config.json`; see `workspaces.config.example.json`), validated
once at startup; the server refuses to start on any error.

```json
{
  "namespaces": {
    "github": {
      "box": { "type": "docker", "image": "workspaces/default:dev" },
      "defaultTtl": "7d",
      "labels": { "team": "x" }
    }
  }
}
```

- `box.type` selects a box package; the rest of `box` is that package's
  settings, validated by the schema it exports (`docker`: `image`, optional
  `socketPath`; `fake`: optional `image`). There are no separate provider or
  image sections.
- `defaultTtl` (ISO 8601 or shorthand like `7d`, `12h`; default `P14D`) applies
  when a workspace is created without a `ttl`.
- Without a config file the server runs one `default` namespace on Docker with
  `workspaces/default:dev` (or the fake box when `WORKSPACES_BOX=fake`).
- Port, host, store and web root are environment variables; see
  `apps/server/README.md`.

Auth is left out for now. With no auth, the default host `127.0.0.1` keeps the
service local to the machine.
