import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { type BoxRuntime, type BoxSettings, createFakeRuntime } from "@workspaces/box";
import { AcaBoxSettings, checkServiceUrl, createAcaRuntime } from "@workspaces/box-aca";
import {
  createDockerRuntime,
  DEFAULT_SOCKET_PATH,
  DockerBoxSettings,
} from "@workspaces/box-docker";
import {
  createCore,
  createStore,
  type NamespaceDef,
  startExpiryLoop,
  startReaperLoop,
} from "@workspaces/core";
import { type Backend, createMemoryStore } from "@workspaces/store";
import { createSqliteStore } from "@workspaces/store-sqlite";
import { startTelemetry } from "@workspaces/telemetry";
import { type Context, Hono, type Next } from "hono";
import { matchedRoutes } from "hono/route";
import { createApp, createInternalApp } from "./app.js";
import { parseConfig, type SecretRef } from "./config.js";

// Off unless an OTLP endpoint is set; then exports traces and metrics over OTLP/HTTP.
const telemetry = startTelemetry({
  endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  serviceName: process.env.OTEL_SERVICE_NAME ?? "workspaces",
});
const { log } = telemetry;

const port = Number(process.env.WORKSPACES_PORT ?? 8080);
const hostname = process.env.WORKSPACES_HOST ?? "127.0.0.1";
// Boxes call the internal API. Without WORKSPACES_INTERNAL_HOST it shares the public listener;
// set it (e.g. to the docker0 address 172.17.0.1) when the public host isn't reachable from boxes.
const internalHost = process.env.WORKSPACES_INTERNAL_HOST;
const internalPort = Number(
  process.env.WORKSPACES_INTERNAL_PORT ?? (internalHost ? port + 1 : port),
);
const internalUrl =
  process.env.WORKSPACES_INTERNAL_URL ?? `http://host.docker.internal:${internalPort}`;

const boxEnv: Record<string, string> = {
  WORKSPACES_URL: internalUrl,
};
// Temporary: the box's Copilot CLI auth comes straight from the server env.
for (const name of [
  "COPILOT_GITHUB_TOKEN",
  "WORKSPACES_AGENT_CMD",
]) {
  const value = process.env[name];
  if (value) {
    boxEnv[name] = value;
  }
}

const readSecret = (ref: SecretRef): string => {
  if ("file" in ref) {
    return readFileSync(ref.file, "utf8");
  }
  const value = process.env[ref.env];
  if (!value) {
    throw new Error(`${ref.env} is not set`);
  }
  // Env vars often carry PEMs with literal "\n".
  return value.replace(/\\n/g, "\n");
};

const loadNamespaces = (): NamespaceDef[] => {
  const path = process.env.WORKSPACES_CONFIG ?? "./workspaces.config.json";
  if (!existsSync(path)) {
    log("info", `no config at ${path}; using a single 'default' namespace`);
    return parseConfig({
      namespaces: {
        default: {
          box:
            process.env.WORKSPACES_BOX === "fake"
              ? {
                  type: "fake",
                }
              : {
                  type: "docker",
                  image: "workspaces/default:dev",
                },
        },
      },
    });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Could not read workspaces config ${path}: ${(e as Error).message}`);
  }
  return parseConfig(raw, readSecret);
};

const namespaces = (() => {
  try {
    return loadNamespaces();
  } catch (e) {
    log("error", (e as Error).message);
    process.exit(1);
  }
})();

if (namespaces.some((ns) => ns.box.type === "aca-sandbox")) {
  const urlError = checkServiceUrl(internalUrl);
  if (urlError) {
    log("error", `${urlError}; set WORKSPACES_INTERNAL_URL to the service's public https URL`);
    process.exit(1);
  }
}

// One runtime per box type (and Docker socket or sandbox group), shared by every namespace using it.
const runtimes = new Map<string, BoxRuntime>();
const runtimeFor = (box: BoxSettings): BoxRuntime => {
  if (box.type === "aca-sandbox") {
    const settings = AcaBoxSettings.parse(box);
    const id = JSON.stringify(settings);
    let runtime = runtimes.get(id);
    if (!runtime) {
      runtime = createAcaRuntime({
        settings,
      });
      runtimes.set(id, runtime);
    }
    return runtime;
  }
  const docker = box.type === "docker" ? DockerBoxSettings.parse(box) : undefined;
  const socketPath = docker?.socketPath ?? DEFAULT_SOCKET_PATH;
  const network = docker?.network;
  const id = `${box.type}:${socketPath}:${network ?? ""}`;
  let runtime = runtimes.get(id);
  if (!runtime) {
    if (box.type === "docker") {
      runtime = createDockerRuntime({
        socketPath,
        network,
      });
    } else if (box.type === "fake") {
      runtime = createFakeRuntime();
    } else {
      throw new Error(`Unknown box type '${box.type}'`);
    }
    runtimes.set(id, runtime);
  }
  return runtime;
};

const openBackend = (): Backend => {
  const kind = process.env.WORKSPACES_STORE ?? "sqlite";
  if (kind === "memory") {
    return createMemoryStore();
  }
  if (kind !== "sqlite") {
    throw new Error(`Unknown WORKSPACES_STORE '${kind}'`);
  }
  const path = process.env.WORKSPACES_DB_PATH ?? "./data/workspaces.db";
  if (path !== ":memory:") {
    mkdirSync(dirname(path), {
      recursive: true,
    });
  }
  return createSqliteStore({
    path,
  });
};

const core = createCore({
  namespaces,
  runtimeFor,
  store: createStore(openBackend()),
  boxEnv,
  lostAfterMs: Number(process.env.WORKSPACES_LOST_AFTER_MS ?? 120_000),
  observer: telemetry.observer,
});
const tracedCore = telemetry.traceCore(core);

// Counts messages stored before namespace totals existed; a no-op once done.
await core.metrics.backfill({
  requestId: "backfill",
});

// Indexes workspaces stored before the expiry index existed; a no-op once done.
await core.workspaces.backfillExpiry({
  requestId: "backfill",
});

const traced = (c: Context, next: Next) =>
  telemetry.traceRequest(
    {
      method: c.req.method,
      path: c.req.path,
      // The first handler, not middleware or the static catch-all.
      route: () => matchedRoutes(c).find((r) => r.method !== "ALL")?.path ?? c.req.path,
    },
    async () => {
      await next();
      return c.res.status;
    },
  );

// Sweeps once now (e.g. messages lost while the service was down), then on an interval.
const reaper = startReaperLoop(core.reaper, {
  intervalMs: Number(process.env.WORKSPACES_REAPER_INTERVAL_MS ?? 30_000),
  log: (line) => log("info", line),
});

// Deletes workspaces past their expiresAt, once now and then on an interval.
const expiry = startExpiryLoop(core.workspaces, {
  intervalMs: Number(process.env.WORKSPACES_SWEEP_INTERVAL_MS ?? 60_000),
  log: (line) => log("info", line),
});

const webRoot =
  process.env.WORKSPACES_WEB_ROOT ??
  fileURLToPath(new URL("../../web/dist/public", import.meta.url));

const app = new Hono()
  .use("/api/*", traced)
  .use("/internal/*", traced)
  .route("/", createApp(tracedCore));
if (!internalHost) {
  app.route("/", createInternalApp(tracedCore));
}
app
  .use("*", async (c, next) =>
    c.req.path.startsWith("/api/") || c.req.path.startsWith("/internal/") ? c.notFound() : next(),
  )
  .use(
    "*",
    serveStatic({
      root: webRoot,
    }),
  )
  .get(
    "*",
    serveStatic({
      root: webRoot,
      path: "index.html",
    }),
  );

const servers = [
  serve(
    {
      fetch: app.fetch,
      port,
      hostname,
    },
    (info) => {
      log("info", `workspaces listening on http://${info.address}:${info.port}`, {
        otel: telemetry.enabled,
      });
    },
  ),
];

if (internalHost) {
  servers.push(
    serve(
      {
        fetch: new Hono().use("*", traced).route("/", createInternalApp(tracedCore)).fetch,
        port: internalPort,
        hostname: internalHost,
      },
      (info) => {
        log("info", `internal API listening on http://${info.address}:${info.port}`);
      },
    ),
  );
}
log("info", `boxes reach the internal API at ${internalUrl}`);

const shutdown = async () => {
  await Promise.all([
    reaper.stop(),
    expiry.stop(),
  ]);
  await telemetry.shutdown().catch(() => undefined);
  for (const server of servers) {
    server.close();
  }
  process.exit(0);
};
for (const signal of [
  "SIGTERM",
  "SIGINT",
] as const) {
  process.once(signal, () => void shutdown());
}
