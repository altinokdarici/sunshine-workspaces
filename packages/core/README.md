# @workspaces/core

The Workspaces Service logic: namespaces, workspaces, messages, box lifecycle and storage. Transport-agnostic: functions take `ctx` and return a `Result` with typed errors.

Namespaces are passed in as `NamespaceDef`s (`createCore({ namespaces })`) and are read-only; there is no namespace storage. Each defines its box settings, `defaultTtl` and labels.

Each workspace owns a box, created and destroyed through the `BoxRuntime` returned by the injected `runtimeFor(boxSettings)` (defaults to one in-memory fake). The workspace record stores the box settings used at creation, and delete uses those.

Workspaces persist through `createStore(backend)` over a `@workspaces/store` `Backend` (defaults to the in-memory backend). Updates and deletes are conditional on the etag read, so concurrent writers get `Conflict` instead of lost updates. Partition: `workspaces/<namespace>` (key = workspace key).

Messages live in partition `messages/<namespace>/<key>` with ids that sort by creation. `messages.next` claims the oldest queued message by etag CAS (at most one running per workspace), and `messages.complete` records the answer or error. At create, each box gets a random token (only its sha256 is stored) and `boxEnv` plus `WORKSPACES_TOKEN`/`WORKSPACES_WORKSPACE` as env. `messages.authorize` checks the token. Deleting a workspace deletes its messages and session log.

The session log (partition `session/<namespace>/<key>`) holds the box's redacted `events.jsonl` lines (`redact.ts`), appended in chunks under a CAS'd line count. Claiming a message appends a `workspaces.turn` marker; the same type from the box is dropped. `messages.session` reads pages by line offset.

`core.lifecycle` hibernates and resumes workspaces (`ready → hibernating → hibernated → resuming → ready`), one etag CAS per step, persisting the new box ref. `hibernate` is a `Conflict` while a message is queued or running, or when the box runtime's `capabilities.snapshot` is `"none"` (the reaper also skips idle hibernate for those); posting a message to a hibernated workspace wakes it in the background; `settle()` waits for transitions in flight (tests). `core.reaper.sweep` also hibernates ready workspaces idle past the namespace's `idleTimeout` (default `PT15M`, `null` = never), resumes hibernated ones with queued messages and retries transitions stuck for `stuckAfterMs` (default 5 min).

Claiming sets a message's `heartbeatAt`, and `messages.heartbeat` refreshes it. `messages.complete` is idempotent for the same result and `Conflict` for any other once finished. `core.reaper.sweepLostMessages` fails running messages with no heartbeat for `lostAfterMs` (default 2 min) as `lost: the agent stopped responding`; `core.reaper.sweep` runs every reaper task once, and `startReaperLoop(core.reaper, { intervalMs })` runs it now and on an interval until `stop()`.

When a message finishes (`complete`, or failed as lost), `usage.ts` derives its `usage` from its session events (the lines after its turn marker; the claim stores the log's line count as an internal `sessionOffset`) and the message gets `timings` (queue, run, wall). Box operations (create, hibernate, resume, including failures) are appended to partition `lifecycle/<namespace>/<key>` with their trigger and duration. `core.metrics.get` aggregates both into `WorkspaceMetrics`, including the running/hibernated timeline (`metrics.ts`). `core.metrics.namespace` rolls up every workspace of a namespace over the last 7, 30 or 90 UTC days into `NamespaceMetrics` (`namespace-metrics.ts`): it reads all their messages, so cost grows with the namespace. An optional `Observer` (`createCore({ observer })`) is told after a message finishes (with its session events) and after a box operation is recorded; `buildSpans` (`spans.ts`) turns session events into timed model, tool and sub-agent spans for it. Core has no OpenTelemetry dependency. See `docs/design/telemetry.md`.

`core.github.token(ctx, ns, key, messageId)` mints a GitHub App installation token for a running message of a namespace with `copilot.githubApp` (`NotFound` without one). App JWTs and installation ids are cached; tokens are revoked best effort when the message finishes. GitHub is called through the injected `fetch`. See "GitHub App tokens" in `docs/design/workspaces-internal.md`.

## Boundaries

No HTTP or other transport concerns. No reading config or env; dependencies are passed in.
