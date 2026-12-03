import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { type BoxRuntime, createFakeRuntime } from "@workspaces/box";
import { createDockerRuntime } from "@workspaces/box-docker";
import { createCore, createStore } from "@workspaces/core";
import { type Backend, createMemoryStore } from "@workspaces/store";
import { createSqliteStore } from "@workspaces/store-sqlite";
import { Hono } from "hono";
import { createApp } from "./app.js";

const port = Number(process.env.WORKSPACES_PORT ?? 8080);
const hostname = process.env.WORKSPACES_HOST ?? "127.0.0.1";

const defaultImage = process.env.WORKSPACES_DEFAULT_IMAGE ?? "alpine:3";
const runtime = process.env.WORKSPACES_BOX === "fake" ? createFakeRuntime() : createDockerRuntime();
const box: BoxRuntime = {
  ...runtime,
  create: (spec) =>
    runtime.create({
      ...spec,
      image: spec.image === "default" ? defaultImage : spec.image,
    }),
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
  box,
  store: createStore(openBackend()),
});
await core.namespaces.create(
  {
    requestId: "startup",
  },
  "default",
  {},
);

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
