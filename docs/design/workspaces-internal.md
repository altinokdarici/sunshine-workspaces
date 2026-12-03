# Workspaces Service: internal architecture

How the Workspaces Service is built inside. For the components around it, see
[architecture.md](architecture.md). For the public API, see
[workspaces-api.md](workspaces-api.md).

![Workspaces Service internals](img/workspaces-internal.svg)

## Layers

- **Transports** are thin adapters. Each one turns a request into a `ctx` and
  a core call, then maps the result back.
  - **HTTP `/api/v1`**: routes, problem+json errors, the OpenAPI spec. It also
    serves the Web UI.
  - **MCP**: each tool calls the core directly.
  - **Later**: gRPC, or in-process calls for tests and the single executable.
- **Core API**: plain TypeScript functions such as
  `createWorkspace(ctx, key, input)` and `postMessage(ctx, key, msg)`. They
  validate input with zod, scope everything to `ctx.namespace` and return
  typed errors (`NotFound`, `Conflict`, …). The core knows nothing about HTTP.
- **Domain**: Namespaces, Workspaces and the per-workspace Inbox.
- **Runtime**:
  - **Orchestrator**: one loop per workspace with a single owner (a lease):
    wake the box, deliver the message, collect the output, and hibernate when
    idle.
  - **Reaper**: a periodic sweep. It expires TTLs, hibernates boxes left
    idle, deletes orphaned boxes and retries workspaces stuck in a
    transition.
  - **Box Manager**: creates, rehydrates, hibernates and deletes boxes. One
    built-in backend for now, behind an interface.
  - **Agent channel**: talks to the Agent Host inside the box.
- **Store interface**: records, inbox and leases. Core maps records onto a
  small key-value `Backend` (`@workspaces/store`): `get`, atomic
  single-partition `batch` of puts/deletes with etag preconditions
  (`StoreConflict` on failure), and ordered prefix `list`. SQLite locally
  (`@workspaces/store-sqlite`); Cosmos DB or Postgres when hosted. Every
  backend must pass the shared contract suite.
- **Telemetry**: OpenTelemetry traces, metrics and logs.

## Call context

Each transport builds a `ctx` per request and passes it into every core call:

```ts
type Ctx = {
  namespace: string;      // from the route or MCP argument
  requestId: string;      // tracing and logs
  signal?: AbortSignal;   // cancel when the client disconnects
};
```

There is no auth for now. When auth is added, a `principal` field joins
`ctx` and the core function signatures don't change.

## Composition

`main.ts` is the only place that reads config. It builds everything once per
process and passes each part only what it needs:

```ts
const config = loadConfig();                 // defaults < file < env < flags
const store  = await createStore(config.db);  // URL scheme picks the adapter
const boxes  = createBoxManager();
const core   = createCore({ store, boxes, defaults: config.defaults });
startHttp(core, config.http);
startMcp(core);
```

- `core` is created once per process and shared by all requests. Only `ctx`
  is per request.
- Per-workspace state lives in the store, not in memory, so more processes
  can run side by side later.
- Modules are factory functions returning plain objects, not classes.
  Interfaces are TypeScript types, and test fakes are object literals.

## Configuration

One zod schema, validated once at startup. Every field has a default, so a
local run needs no config.

```ts
const Config = z.object({
  db:        z.string().default("sqlite:./workspaces.db"),  // sqlite: | postgres:// | cosmos://
  http:      z.object({ port: z.number().default(7070), host: z.string().default("127.0.0.1") }).default({}),
  defaults:  z.object({ ttl: z.string().default("7d"), idleHibernate: z.string().default("10m") }).default({}),
  telemetry: z.object({ otlpEndpoint: z.string().optional() }).default({}),
});
```

Sources, later wins: defaults, an optional `workspaces.config.json`,
environment variables (`WORKSPACES_DB`, …), CLI flags. With no auth, the
default host `127.0.0.1` keeps the service local to the machine.

Box providers, image catalogs and auth are left out for now.
