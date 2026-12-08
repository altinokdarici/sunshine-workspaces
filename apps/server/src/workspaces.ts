import {
  CreateWorkspace,
  UpdateWorkspace,
  WorkspaceKey,
  WorkspaceListQuery,
} from "@workspaces/contract";
import type { Core } from "@workspaces/core";
import { Hono } from "hono";
import { coreError, ctxOf, problem } from "./http.js";

export const workspaceRoutes = (core: Core) => {
  const app = new Hono();

  app.post("/namespaces/:ns/workspaces/:key", async (c) => {
    const key = WorkspaceKey.safeParse(c.req.param("key"));
    if (!key.success) {
      return problem(c, 400, "Invalid", "Invalid workspace key");
    }
    const body = CreateWorkspace.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return problem(c, 400, "Invalid", body.error.message);
    }

    const result = await core.workspaces.create(ctxOf(c), c.req.param("ns"), key.data, body.data);
    return result.ok ? c.json(result.value, 201) : coreError(c, result.error);
  });

  app.get("/namespaces/:ns/workspaces", async (c) => {
    const query = WorkspaceListQuery.safeParse({
      ...c.req.query(),
      label: c.req.queries("label"),
    });
    if (!query.success) {
      return problem(c, 400, "Invalid", query.error.message);
    }
    const result = await core.workspaces.list(ctxOf(c), c.req.param("ns"), query.data);
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  app.get("/namespaces/:ns/workspaces/:key", async (c) => {
    const result = await core.workspaces.get(ctxOf(c), c.req.param("ns"), c.req.param("key"));
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  app.put("/namespaces/:ns/workspaces/:key", async (c) => {
    const body = UpdateWorkspace.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return problem(c, 400, "Invalid", body.error.message);
    }
    const result = await core.workspaces.update(
      ctxOf(c),
      c.req.param("ns"),
      c.req.param("key"),
      body.data,
    );
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  app.get("/namespaces/:ns/workspaces/:key/metrics", async (c) => {
    const result = await core.metrics.get(ctxOf(c), c.req.param("ns"), c.req.param("key"));
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  app.post("/namespaces/:ns/workspaces/:key/hibernate", async (c) => {
    const result = await core.lifecycle.hibernate(ctxOf(c), c.req.param("ns"), c.req.param("key"));
    return result.ok ? c.json(result.value, 202) : coreError(c, result.error);
  });

  app.post("/namespaces/:ns/workspaces/:key/resume", async (c) => {
    const result = await core.lifecycle.resume(ctxOf(c), c.req.param("ns"), c.req.param("key"));
    return result.ok ? c.json(result.value, 202) : coreError(c, result.error);
  });

  app.delete("/namespaces/:ns/workspaces/:key", async (c) => {
    const result = await core.workspaces.delete(ctxOf(c), c.req.param("ns"), c.req.param("key"));
    return result.ok ? c.body(null, 204) : coreError(c, result.error);
  });

  return app;
};
