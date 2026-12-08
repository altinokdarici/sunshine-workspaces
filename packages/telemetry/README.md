# @workspaces/telemetry

`startTelemetry({ endpoint, serviceName })`: OpenTelemetry export for the service, on the standard Node SDK with OTLP/HTTP exporters. Without an `endpoint` it starts nothing and every hook is a no-op.

It returns:

- `observer`: a core `Observer` that turns finished messages into a `message` trace (`queue`, `run`, and model, tool and sub-agent spans from `buildSpans`) and box operations into `box.<kind>` spans, and records the metrics.
- `traceRequest`: runs one HTTP request in a server span.
- `traceCore(core)`: wraps every core function in a `core.<group>.<fn>` span.
- `log(level, msg, attrs)`: JSON lines with the active `trace_id`.
- `shutdown()`: flushes the exporters.

Span, metric and log shapes: `docs/design/telemetry.md`.

## Boundaries

Export only. No business logic and no reading back: usage and lifecycle data come from the store via core, never from a telemetry backend. Does not read config; `apps/server/src/main.ts` passes the endpoint in. The OpenTelemetry packages are pinned here and used nowhere else.
