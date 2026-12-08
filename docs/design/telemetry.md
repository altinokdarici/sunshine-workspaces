# Telemetry, usage and box lifecycle

How the service measures what each message used and what each box did, and
how the web UI shows it. Everything the UI shows comes from our own API and
store; an external telemetry backend is optional and only for operators.

## Sources

- **Copilot session events.** The agent host already ships Copilot's
  `events.jsonl` lines to `POST …/events`; core redacts and appends them to
  the session log after the message's `workspaces.turn` marker. These are the
  only source for model calls, tokens, credits and tool results. Copilot's own
  OpenTelemetry export is not used: it loses the root span and all metrics on
  SIGTERM, its tool spans always report success, and it ignores
  `TRACEPARENT`.
- **Service timestamps.** The message record (`createdAt`, `startedAt`,
  `finishedAt`) and the lifecycle log (below).

## Per-message usage

When a message finishes (`messages.complete`, or the reaper failing it as
lost), core reads the session lines between its turn marker and the next one
and computes `usage` (`packages/core/src/usage.ts`). The agent host ships the
last events before posting the result, so they are in by then. The claim
records the session log's line count on the message (internal
`sessionOffset`, never sent to clients) so the read starts near the marker.

| Field | Rule |
|---|---|
| `tokens` | sum of `session.usage_record` `data.usage` `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `reasoningTokens`. Input already includes cache reads; never add them. |
| `nanoAiu`, `aic` | sum of `usage.copilotUsage.totalNanoAiu`; `aic = nanoAiu / 1e9`, 4 decimals (1 AIC = 10⁹ nano AIU) |
| `premiumRequests` | sum of `usage.cost` (the model multiplier) for calls with `initiator: "user"` only. Summing every call's cost over-counts. |
| `llm` | calls, user and agent calls, and a latency histogram of `usage.duration` |
| `models` | per `usage.model`: calls, tokens, nanoAiu, latency; at most 8 by nanoAiu then calls, the rest merged into `other` |
| `tools` | `tool.execution_start` / `tool.execution_complete` paired by `toolCallId`; duration from the two event timestamps; at most 32 by calls, the rest in `other` |
| `toolFailures` | a completed call with `success: false`, or a `shellExecution.exitCode` other than 0 (even when `success` is true) |
| `subagents` | `subagent.started` count |
| `errors`, `aborted` | `session.error` count plus `abort` events; `aborted` if any `abort` |
| `copilotVersion` | `session.start` / `session.resume` `data.copilotVersion` |

`session.shutdown` totals are cumulative across `--resume`, so they are not
used. A message whose agent reported no events (e.g. `WORKSPACES_AGENT_CMD`)
has no `usage`; the UI shows `—`, never 0.

**Latency histogram.** Buckets with upper bounds 250, 500, 1000, 2000, 3000,
5000, 8000, 13000, 21000, 34000, 55000 ms and an overflow bucket. A
percentile q is the upper bound of the first bucket whose cumulative count
reaches `ceil(q × count)`, clamped to [min, max]; the overflow bucket returns
max. Histograms merge exactly (add buckets), so workspace-level model and tool
percentiles are true histogram percentiles, not a max of per-message p95s.

**Timings.** `queueMs` = createdAt → startedAt (includes waking a hibernated
box), `runMs` = startedAt → finishedAt (the agent host working; the UI calls
it active time), `wallMs` = createdAt → finishedAt.

## Box lifecycle

Every box operation is appended, when it finishes, to the partition
`lifecycle/<namespace>/<key>` (ids sort by time):

```ts
{ id; kind: "create" | "hibernate" | "resume" | "delete";
  trigger: "api" | "idle" | "message" | "retry" | "expiry";
  startedAt; finishedAt; durationMs; ok: boolean; error?: string }
```

- **create**: from the create request to the box existing (`BoxRuntime.create`,
  a cold start). A failed create leaves no workspace and no record.
- **hibernate**: from entering `hibernating` to `hibernated` (e.g. `docker
  stop`), or the failure.
- **resume**: from entering `resuming` to `ready` (e.g. `docker start`), or the failure.
- `trigger`: `api` (explicit call), `idle` (reaper idle timeout), `message` (a
  message woke it), `retry` (reaper retried a stuck transition; `startedAt` is
  the retry).
- **delete**: from the delete request (or the expiry sweep) to the box being
  destroyed, or the failure. Delete removes the workspace with its lifecycle
  log, so it is only reported to the observer (span, metric and log line),
  never stored.
- `expiry`: the TTL sweep deleted an expired workspace.

`GET …/metrics` derives the **timeline** from the successful events: the box
is running from create (or the workspace's `createdAt` for workspaces older
than the log) until a hibernate finishes, then hibernated until the next
resume starts. The last segment is open. Each running segment counts the
messages that started in it. Create, resume and hibernate durations are
summarised as `{count, p50Ms (true median), maxMs}`.

## UI

The UI reads `GET …/metrics` only, never a telemetry backend.

The workspace page has two tabs, **Conversation** and **Metrics**
(`?tab=metrics`, an ARIA tablist with arrow keys). A stats strip under the
header shows messages, AIC, active time and box state. Metrics poll every 2 s
while a message is queued or running, otherwise every 20 s, and pause while the
browser tab is hidden.

The Metrics tab, top to bottom:

- **Totals** — AI credits (with premium requests), messages by outcome, tokens
  with cache hit rate, LLM calls (user/agent), tool calls (failures,
  sub-agents), active time (with total queued).
- **Per message** — newest first: prompt, status, AIC bar, token stack
  (cached / uncached input / output), LLM and tool calls, and a queued/running
  phase bar on a shared scale. An AIC sparkline sits in the header.
- **Tools** — calls, failures, p50/p95.
- **Box lifecycle** — summary (`Running now · N runs, X running, Y
  hibernated`), a timeline with log-scaled widths (running 116–190 px,
  hibernated gaps 92–136 px, drawn dashed and labelled), markers for created,
  resumed, hibernated and failed (diamond, inside its segment), an ordered,
  accessible event list with trigger, duration and error and the hibernated
  gaps between, and Create / Resume / Hibernate stat pairs (`count · p50 · max`).
- **Models**, **Token mix** and an **LLM latency** histogram over
  `LATENCY_BOUNDS_MS`.
- A footer note on what AIC is.

States: a skeleton (`aria-busy`) while loading, `Could not load metrics: …`
without data, `Refresh failed: …` above stale data, and an info banner when no
message has usage yet. A missing value renders `—`, never `0`.

## OpenTelemetry export

Optional, for operators. Off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set
(OTLP/HTTP, e.g. `http://localhost:4318`; `OTEL_SERVICE_NAME` defaults to
`workspaces`). `packages/telemetry` starts the standard Node SDK there, and
`apps/server/src/main.ts` wires it. Nothing reads telemetry back: the UI and
API use only the store. There is no OTLP relay and no Copilot OTel export;
everything comes from the service itself and the stored session events.

Core knows nothing of OpenTelemetry. It calls an optional `Observer`
(`messageFinished` with the message and its session events,
`lifecycleRecorded` with the box operation) after the record is stored;
observer errors are swallowed.

**Spans**

- `GET /api/v1/…/:key/metrics` and the other routes: one server span per
  request on `/api` and `/internal`, named by Hono route.
- `core.<group>.<fn>`: one span per core call made by the HTTP layer; a
  `{ ok: false }` result marks it as an error.
- `message`: a root span per finished message, `createdAt → finishedAt`,
  with children `queue` (until claimed) and `run` (claimed → result). Under
  `run`, `buildSpans` (`packages/core/src/spans.ts`) rebuilds operations from
  event timestamps: `chat <model>` per `session.usage_record` (ending at the
  record, starting `duration` earlier), `execute_tool <name>` per tool call
  (failed when `success` is false or the exit code is non-zero), and
  `invoke_agent <name>` per sub-agent, with its tools and model calls nested
  under it by `parentToolCallId`. Attributes follow the GenAI conventions
  (`gen_ai.request.model`, `gen_ai.usage.*`, `gen_ai.tool.name`).
- `box.create`, `box.hibernate`, `box.resume`: a root span per box
  operation, with trigger and outcome.

**Metrics** (all with `workspaces.namespace`)

| Name | Type | Attributes |
| --- | --- | --- |
| `workspaces.messages` | counter | `outcome` (done, failed, lost, aborted) |
| `workspaces.message.duration` | histogram (s) | `outcome` |
| `workspaces.message.queue.duration` | histogram (s) | |
| `gen_ai.client.token.usage` | counter | `gen_ai.request.model`, `gen_ai.token.type` (input, output, cache_read) |
| `workspaces.ai_credits` | counter | `gen_ai.request.model` |
| `workspaces.tool.calls` | counter | `gen_ai.tool.name`, `outcome` |
| `workspaces.box.operation.duration` | histogram (s) | `workspaces.box.operation` (create = cold start, hibernate, resume), `workspaces.box.trigger`, `outcome` |

Workspace keys are span attributes only, never metric attributes, to keep
cardinality bounded.

**Logs.** The server writes one JSON object per line to stdout (stderr for
warnings and errors) with `time`, `level`, `msg`, and `trace_id`/`span_id`
when a span is active. `message finished` and `box <kind>` lines carry the
trace id of their span, so a log line leads to its trace.
