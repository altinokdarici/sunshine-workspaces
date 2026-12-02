import { serve } from "@hono/node-server";
import { createCore } from "@workspaces/core";
import { createApp } from "./app.js";

const port = Number(process.env.WORKSPACES_PORT ?? 8080);
const hostname = process.env.WORKSPACES_HOST ?? "127.0.0.1";

const core = createCore();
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
