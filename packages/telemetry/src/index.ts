import {
  type Attributes,
  type Context,
  context,
  metrics,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";
import type { LifecycleEvent, Message } from "@workspaces/contract";
import { buildSpans, type EventSpan, type Observer, type SessionEvent } from "@workspaces/core";

export type TelemetryOptions = {
  /** OTLP/HTTP endpoint, e.g. `http://localhost:4318`. Telemetry is off without one. */
  endpoint?: string | undefined;
  serviceName?: string;
  serviceVersion?: string;
};

export type LogLevel = "info" | "warn" | "error";

export type Telemetry = {
  enabled: boolean;
  /** Hooks for `createCore`: per-message and box lifecycle spans and metrics. */
  observer: Observer;
  /** Runs one HTTP request in a server span; `run` returns the response status. */
  traceRequest: (
    request: {
      method: string;
      path: string;
      route: () => string;
    },
    run: () => Promise<number>,
  ) => Promise<void>;
  /** Wraps every function of every core group in a span named `core.<group>.<fn>`. */
  traceCore: <T extends object>(core: T) => T;
  /** One JSON line on stdout, with the active `trace_id` and `span_id`. */
  log: (level: LogLevel, msg: string, attrs?: Record<string, unknown>) => void;
  shutdown: () => Promise<void>;
};

const SCOPE = "@workspaces/telemetry";

const log: Telemetry["log"] = (level, msg, attrs = {}) => {
  const span = trace.getSpan(context.active())?.spanContext();
  const line = {
    time: new Date().toISOString(),
    level,
    msg,
    ...(span && trace.isSpanContextValid(span)
      ? {
          trace_id: span.traceId,
          span_id: span.spanId,
        }
      : {}),
    ...attrs,
  };
  (level === "info" ? process.stdout : process.stderr).write(`${JSON.stringify(line)}\n`);
};

const outcomeOf = (m: Message) =>
  m.usage?.aborted
    ? "aborted"
    : m.status === "failed" && m.error?.startsWith("lost")
      ? "lost"
      : m.status;

const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : Number.NaN);

/** Starts the OpenTelemetry SDK when an endpoint is given; otherwise every hook is a no-op. */
export const startTelemetry = ({
  endpoint,
  serviceName = "workspaces",
  serviceVersion,
}: TelemetryOptions): Telemetry => {
  if (!endpoint) {
    return {
      enabled: false,
      observer: {},
      traceRequest: async (_req, run) => {
        await run();
      },
      traceCore: (core) => core,
      log,
      shutdown: async () => undefined,
    };
  }

  const base = endpoint.replace(/\/+$/, "");
  const sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter({
      url: `${base}/v1/traces`,
    }),
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({
          url: `${base}/v1/metrics`,
        }),
        exportIntervalMillis: 15_000,
      }),
    ],
  });
  sdk.start();

  const tracer = trace.getTracer(SCOPE, serviceVersion);
  const meter = metrics.getMeter(SCOPE, serviceVersion);
  const messageCount = meter.createCounter("workspaces.messages", {
    description: "Finished messages, by outcome.",
  });
  const messageDuration = meter.createHistogram("workspaces.message.duration", {
    description: "Message time from queued to finished, by outcome.",
    unit: "s",
  });
  const queueDuration = meter.createHistogram("workspaces.message.queue.duration", {
    description: "Message time from queued to claimed by the agent host.",
    unit: "s",
  });
  const tokenUsage = meter.createCounter("gen_ai.client.token.usage", {
    description: "Tokens by model and type (input, output, cache_read).",
    unit: "{token}",
  });
  const credits = meter.createCounter("workspaces.ai_credits", {
    description: "AI credits (AIC) reported by Copilot, by model.",
  });
  const toolCalls = meter.createCounter("workspaces.tool.calls", {
    description: "Tool calls, by tool and outcome.",
  });
  const boxDuration = meter.createHistogram("workspaces.box.operation.duration", {
    description: "Box create (cold start), hibernate and resume, by outcome and trigger.",
    unit: "s",
  });

  const endSpan = (span: Span, ok: boolean, end: number, message?: string) => {
    if (!ok) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        ...(message
          ? {
              message,
            }
          : {}),
      });
    }
    span.end(end);
  };

  const child = (parent: Context, name: string, start: number, attributes: Attributes = {}) =>
    tracer.startSpan(
      name,
      {
        startTime: start,
        attributes,
      },
      parent,
    );

  /** Model, tool and sub-agent spans under `run`, nested by sub-agent `toolCallId`. */
  const eventSpans = (run: Context, events: SessionEvent[]) => {
    const spans = buildSpans(events);
    const parents = new Map<string, Context>();
    for (const s of spans) {
      const parent = (s.parentId && parents.get(s.parentId)) || run;
      const span = child(parent, s.name, s.startMs, s.attributes);
      if (s.kind === "subagent") {
        parents.set(s.id, trace.setSpan(run, span));
      }
      endSpan(span, s.ok, s.endMs);
    }
    return spans;
  };

  const countEvents = (spans: EventSpan[], attrs: Attributes) => {
    for (const s of spans) {
      if (s.kind === "tool") {
        toolCalls.add(1, {
          ...attrs,
          "gen_ai.tool.name": String(s.attributes["gen_ai.tool.name"]),
          outcome: s.ok ? "ok" : "failed",
        });
      }
    }
  };

  const observer: Observer = {
    messageFinished: ({ namespace, key, message, events }) => {
      const outcome = outcomeOf(message);
      const created = ms(message.createdAt);
      const started = ms(message.startedAt);
      const finished = ms(message.finishedAt);
      const ws = {
        "workspaces.namespace": namespace,
      };
      const u = message.usage;
      const span = tracer.startSpan(
        "message",
        {
          startTime: created,
          kind: SpanKind.INTERNAL,
          attributes: {
            ...ws,
            "workspaces.workspace": key,
            "workspaces.message.id": message.id,
            "workspaces.message.outcome": outcome,
            ...(u
              ? {
                  "workspaces.message.aic": u.aic,
                  "workspaces.message.premium_requests": u.premiumRequests,
                  "gen_ai.usage.input_tokens": u.tokens.input,
                  "gen_ai.usage.output_tokens": u.tokens.output,
                  "workspaces.message.llm_calls": u.llm.calls,
                  "workspaces.message.tool_calls": u.toolCalls,
                  "workspaces.message.tool_failures": u.toolFailures,
                }
              : {}),
          },
        },
        ROOT_CONTEXT,
      );
      const ctx = trace.setSpan(ROOT_CONTEXT, span);
      if (Number.isFinite(started)) {
        endSpan(child(ctx, "queue", created), true, started);
        const run = child(ctx, "run", started);
        const spans = eventSpans(trace.setSpan(ctx, run), events);
        countEvents(spans, ws);
        endSpan(run, message.status === "done", finished, message.error);
        queueDuration.record((started - created) / 1000, ws);
      }
      endSpan(span, message.status === "done", finished, message.error);

      messageCount.add(1, {
        ...ws,
        outcome,
      });
      if (Number.isFinite(finished)) {
        messageDuration.record((finished - created) / 1000, {
          ...ws,
          outcome,
        });
      }
      for (const m of u?.models ?? []) {
        const attrs = {
          ...ws,
          "gen_ai.request.model": m.model,
        };
        tokenUsage.add(m.tokens.input, {
          ...attrs,
          "gen_ai.token.type": "input",
        });
        tokenUsage.add(m.tokens.output, {
          ...attrs,
          "gen_ai.token.type": "output",
        });
        tokenUsage.add(m.tokens.cacheRead, {
          ...attrs,
          "gen_ai.token.type": "cache_read",
        });
        credits.add(m.nanoAiu / 1e9, attrs);
      }
      log("info", "message finished", {
        trace_id: span.spanContext().traceId,
        span_id: span.spanContext().spanId,
        namespace,
        workspace: key,
        message: message.id,
        outcome,
      });
    },

    lifecycleRecorded: ({
      namespace,
      key,
      event,
    }: {
      namespace: string;
      key: string;
      event: LifecycleEvent;
    }) => {
      const attrs = {
        "workspaces.namespace": namespace,
        "workspaces.box.operation": event.kind,
        "workspaces.box.trigger": event.trigger,
        outcome: event.ok ? "ok" : "failed",
      };
      const span = tracer.startSpan(
        `box.${event.kind}`,
        {
          startTime: ms(event.startedAt),
          attributes: {
            ...attrs,
            "workspaces.workspace": key,
          },
        },
        ROOT_CONTEXT,
      );
      endSpan(span, event.ok, ms(event.finishedAt), event.error);
      boxDuration.record(event.durationMs / 1000, attrs);
      log(event.ok ? "info" : "warn", `box ${event.kind}`, {
        trace_id: span.spanContext().traceId,
        span_id: span.spanContext().spanId,
        namespace,
        workspace: key,
        trigger: event.trigger,
        duration_ms: event.durationMs,
        ...(event.error
          ? {
              error: event.error,
            }
          : {}),
      });
    },
  };

  const traceRequest: Telemetry["traceRequest"] = (req, run) =>
    tracer.startActiveSpan(
      `${req.method} ${req.path}`,
      {
        kind: SpanKind.SERVER,
        attributes: {
          "http.request.method": req.method,
          "url.path": req.path,
        },
      },
      async (span) => {
        try {
          const status = await run();
          const route = req.route();
          span.updateName(`${req.method} ${route}`);
          span.setAttributes({
            "http.route": route,
            "http.response.status_code": status,
          });
          if (status >= 500) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
            });
          }
        } catch (e) {
          span.recordException(e as Error);
          span.setStatus({
            code: SpanStatusCode.ERROR,
          });
          throw e;
        } finally {
          span.end();
        }
      },
    );

  const settle = (span: Span, out: unknown) => {
    const r = out as {
      ok?: unknown;
      error?: {
        code?: string;
      };
    };
    if (r && typeof r === "object" && r.ok === false) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        ...(r.error?.code
          ? {
              message: r.error.code,
            }
          : {}),
      });
    }
    span.end();
    return out;
  };
  const fail = (span: Span, e: unknown) => {
    span.recordException(e as Error);
    span.setStatus({
      code: SpanStatusCode.ERROR,
    });
    span.end();
    throw e;
  };

  /** Core functions return a `Result` (or a promise of one); `{ ok: false }` marks an error. */
  const traceCore = <T extends object>(core: T): T => {
    const wrapped: Record<string, unknown> = {};
    for (const [group, fns] of Object.entries(core)) {
      if (!fns || typeof fns !== "object") {
        wrapped[group] = fns;
        continue;
      }
      const g: Record<string, unknown> = {};
      for (const [name, fn] of Object.entries(fns as Record<string, unknown>)) {
        if (typeof fn !== "function") {
          g[name] = fn;
          continue;
        }
        g[name] = (...args: unknown[]) => {
          const span = tracer.startSpan(`core.${group}.${name}`);
          try {
            const out = context.with(trace.setSpan(context.active(), span), () =>
              (fn as (...a: unknown[]) => unknown)(...args),
            );
            return out instanceof Promise
              ? out.then(
                  (v) => settle(span, v),
                  (e) => fail(span, e),
                )
              : settle(span, out);
          } catch (e) {
            return fail(span, e);
          }
        };
      }
      wrapped[group] = g;
    }
    return wrapped as T;
  };

  return {
    enabled: true,
    observer,
    traceRequest,
    traceCore,
    log,
    shutdown: () => sdk.shutdown(),
  };
};
