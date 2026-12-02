import { serve } from "@hono/node-server";
import { type BoxRuntime, createFakeRuntime } from "@workspaces/box";
import { createDockerRuntime } from "@workspaces/box-docker";
import { createCore } from "@workspaces/core";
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

const core = createCore({
  box,
});
await core.namespaces.create(
  {
    requestId: "startup",
  },
  "default",
  {},
);

serve(
  {
    fetch: createApp(core).fetch,
    port,
    hostname,
  },
  (info) => {
    console.log(`workspaces listening on http://${info.address}:${info.port}`);
  },
);
