import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { type BoxRuntime, type BoxSettings, createFakeRuntime } from "@workspaces/box";
import {
  createDockerRuntime,
  DEFAULT_SOCKET_PATH,
  DockerBoxSettings,
} from "@workspaces/box-docker";
import { createCore, createStore, type NamespaceDef } from "@workspaces/core";
import { type Backend, createMemoryStore } from "@workspaces/store";
import { createSqliteStore } from "@workspaces/store-sqlite";
import { Hono } from "hono";
import { createApp } from "./app.js";
import { parseConfig } from "./config.js";

const port = Number(process.env.WORKSPACES_PORT ?? 8080);
const hostname = process.env.WORKSPACES_HOST ?? "127.0.0.1";

const loadNamespaces = (): NamespaceDef[] => {
  const path = process.env.WORKSPACES_CONFIG ?? "./workspaces.config.json";
  if (!existsSync(path)) {
    console.log(`no config at ${path}; using a single 'default' namespace`);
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
                  image: "alpine:3",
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
  return parseConfig(raw);
};

const namespaces = (() => {
  try {
    return loadNamespaces();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
})();

// One runtime per box type (and Docker socket), shared by every namespace using it.
const runtimes = new Map<string, BoxRuntime>();
const runtimeFor = (box: BoxSettings): BoxRuntime => {
  const socketPath =
    box.type === "docker" ? (DockerBoxSettings.parse(box).socketPath ?? DEFAULT_SOCKET_PATH) : "";
  const id = `${box.type}:${socketPath}`;
  let runtime = runtimes.get(id);
  if (!runtime) {
    if (box.type === "docker") {
      runtime = createDockerRuntime({
        socketPath,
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
});

const webRoot =
  process.env.WORKSPACES_WEB_ROOT ??
  fileURLToPath(new URL("../../web/dist/public", import.meta.url));

const app = new Hono()
  .route("/", createApp(core))
  .use("*", async (c, next) => (c.req.path.startsWith("/api/") ? c.notFound() : next()))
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

serve(
  {
    fetch: app.fetch,
    port,
    hostname,
  },
  (info) => {
    console.log(`workspaces listening on http://${info.address}:${info.port}`);
  },
);
