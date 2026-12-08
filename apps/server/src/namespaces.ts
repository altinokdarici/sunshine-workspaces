import { ListQuery, MetricsDays } from "@workspaces/contract";
import type { Core } from "@workspaces/core";
import { Hono } from "hono";
import { coreError, ctxOf, problem } from "./http.js";

/** Namespaces are declared in config, so they are read-only over HTTP. */
export const namespaceRoutes = (core: Core) => {
  const app = new Hono();

  app.get("/namespaces", async (c) => {
    const query = ListQuery.safeParse(c.req.query());
    if (!query.success) {
      return problem(c, 400, "Invalid", query.error.message);
    }
    const result = await core.namespaces.list(ctxOf(c), query.data);
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  app.get("/namespaces/:ns", async (c) => {
    const result = await core.namespaces.get(ctxOf(c), c.req.param("ns"));
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  app.get("/namespaces/:ns/metrics", async (c) => {
    const days = MetricsDays.safeParse(c.req.query("days"));
    if (!days.success) {
      return problem(c, 400, "Invalid", "days must be 7, 30 or 90");
    }
    const result = await core.metrics.namespace(ctxOf(c), c.req.param("ns"), days.data);
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  return app;
};
