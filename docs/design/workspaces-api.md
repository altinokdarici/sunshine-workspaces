# Workspaces API

High-level shape of the public Workspaces API. See
[architecture.md](architecture.md) for the components.

## Principles

- **Source-agnostic.** The API knows nothing about GitHub, ADO, MCP or any
  other source. Keys, prompts and payloads are opaque to it; integrations own
  the mapping from their events to workspaces and messages.
- **Agent-agnostic.** The API doesn't pick agents or run setup scripts. A
  workspace is just a box plus an AI session; what the agent does (clone a
  repo, use a custom agent, run setup) is expressed in the messages it
  receives.
- **Caller-chosen keys.** A workspace is addressed by an opaque key the caller
  already knows. `POST` creates (`409` if the key exists), `PUT` updates
  mutable fields; callers that want get-or-create treat `409` as success.
- **Async by default.** Posting a message returns immediately; nobody waits on
  an HTTP call for a turn to finish.
- **Durable and ordered.** Messages are appended to the workspace inbox and
  delivered to the agent in the order they were accepted. They are
  deduplicated by an optional `idempotencyKey`.
- **Compute is hidden.** Callers see workspace state, never providers, sandboxes
  or snapshots.
- **Isolated per namespace.** Every workspace belongs to a namespace, and keys
  are unique within it. Authentication is pluggable (Entra ID first); the
  identity setup decides which namespaces a caller can use (an Entra tenant,
  an org, a single user).

## Endpoints

All paths are under `/api/v1`. Bodies are JSON; schemas use TypeScript notation.
Timestamps are ISO 8601 strings. Errors use the shape in [Errors](#errors).

### Namespaces

Locally (auth off) a `default` namespace exists on first start, so nothing
needs onboarding. Who may call which namespace is decided by the auth layer,
not by these endpoints.

#### `POST /namespaces/{ns}`

Create a namespace. Fails with `409` if it already exists.

```ts
// Request
{
  labels?: Record<string, string>;
}

// Response: 201, or 409 (exists)
{
  name: string;
  labels: Record<string, string>;
  workspaceCount: number;
  createdAt: string;
}
```

#### `PUT /namespaces/{ns}`

```ts
// Request
{ labels?: Record<string, string> }   // replaces all labels

// Response: 200 (same shape as POST), or 404
```

#### `GET /namespaces/{ns}`

```ts
// Response: 200 (same shape as POST), or 404
```

#### `GET /namespaces`

Namespaces the caller can access.

```ts
// Query
{ cursor?: string; limit?: number }

// Response: 200
{
  items: { name: string; labels: Record<string, string>; workspaceCount: number; createdAt: string }[];
  nextCursor?: string;
}
```

#### `DELETE /namespaces/{ns}`

Fails with `409` while the namespace still has workspaces.

```ts
// Response: 204, or 404, or 409 (not empty)
```

### Workspaces

Paths below are under `/api/v1/namespaces/{ns}`.

#### `POST /workspaces/{key}`

Create a workspace. Fails with `409` if the key already exists.

```ts
// Request
{
  image?: string;            // box image name, defaults to "default"; immutable
  ttl?: string;              // ISO 8601 duration, e.g. "P14D"
  labels?: Record<string, string>;   // caller-defined, opaque, filterable
}

// Response: 201, or 409 (key exists)
{
  key: string;
  state: "creating" | "ready" | "running" | "hibernated" | "deleting" | "failed";
  image: string;
  ttl: string;
  labels: Record<string, string>;
  pendingMessages: number;   // accepted but not yet delivered to the agent
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}
```

#### `PUT /workspaces/{key}`

Update a workspace's mutable fields. `image` can't change; to switch images,
delete and recreate.

```ts
// Request
{
  ttl?: string;
  labels?: Record<string, string>;   // replaces all labels
}

// Response: 200 (same shape as POST), or 404
```

#### `GET /workspaces/{key}`

```ts
// Response: 200, or 404
{
  key: string;
  state: "creating" | "ready" | "running" | "hibernated" | "deleting" | "failed";
  image: string;
  ttl: string;
  labels: Record<string, string>;
  pendingMessages: number;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  error?: { title: string; detail?: string };   // set when state is "failed"
}
```

#### `GET /workspaces`

```ts
// Query
{
  state?: "creating" | "ready" | "running" | "hibernated" | "deleting" | "failed";
  prefix?: string;           // key prefix
  label?: string[];          // "name=value", all must match
  cursor?: string;
  limit?: number;            // default 50, max 200
}

// Response: 200
{
  items: {
    key: string;
    state: string;
    labels: Record<string, string>;
    pendingMessages: number;
    createdAt: string;
    lastActiveAt: string;
    expiresAt: string;
  }[];
  nextCursor?: string;       // absent on the last page
}
```

#### `DELETE /workspaces/{key}`

Deletes the workspace, its inbox and box. Asynchronous; repeating it returns
`202` until the workspace is gone, then `404`.

```ts
// Response: 202
{ key: string; state: "deleting" }
```

#### `POST /workspaces/{key}/messages`

Append a message to the inbox and wake the box if needed. A repeated
`idempotencyKey` returns the original `id`.

```ts
// Request
{
  prompt: string;
  payload?: unknown;         // opaque JSON, passed through to the agent
  idempotencyKey?: string;
}

// Response: 202
{ id: string }
```

#### `GET /workspaces/{key}/messages`

```ts
// Query
{ cursor?: string; limit?: number }

// Response: 200, in delivery order
{
  items: {
    id: string;
    prompt: string;
    status: "queued" | "delivered" | "completed" | "failed";
    createdAt: string;
  }[];
  nextCursor?: string;
}
```

#### `GET /workspaces/{key}/messages/{id}`

```ts
// Response: 200, or 404
{
  id: string;
  idempotencyKey?: string;
  prompt: string;
  payload?: unknown;
  status: "queued" | "delivered" | "completed" | "failed";
  createdAt: string;
}
```

#### `GET /workspaces/{key}/usage`

Usage for one workspace. Query and response shape TBD.

#### `GET /usage`

Usage for the whole namespace. Query and response shape TBD.

## Errors

JSON problem details (`application/problem+json`):

```ts
{ type: string; title: string; status: number; detail?: string }
```

Common codes: `400`
invalid input, `401/403` auth, `404` unknown namespace or key, `409` conflict (already exists, deleting, namespace not empty), `429` rate or capacity limit with `Retry-After`.

## Open questions

- Cancel the current turn (`POST .../cancel`)?
- Agent output (transcript events, streaming) is out of scope for now.
