import { randomUUID } from "node:crypto";
import {
  CreateNamespace,
  ListQuery,
  NamespaceName,
  type Problem,
  UpdateNamespace,
} from "@workspaces/contract";
import type { Core, CoreError, Ctx } from "@workspaces/core";
import { type Context, Hono } from "hono";

const statusByKind = { Conflict: 409, NotFound: 404 } as const satisfies Record<
  CoreError["kind"],
  number
>;

const problem = (c: Context, status: number, title: string, detail?: string) => {
  const body: Problem = { type: "about:blank", title, status, ...(detail ? { detail } : {}) };
  return c.body(JSON.stringify(body), status as 400, {
    "content-type": "application/problem+json",
  });
};

const coreError = (c: Context, error: CoreError) =>
  problem(c, statusByKind[error.kind], error.kind, error.message);

const ctxOf = (c: Context): Ctx => ({
  requestId: c.req.header("x-request-id") ?? randomUUID(),
  signal: c.req.raw.signal,
});

export const createApp = (core: Core) => {
  const app = new Hono().basePath("/v1");

  app.post("/namespaces/:ns", async (c) => {
    const name = NamespaceName.safeParse(c.req.param("ns"));
    if (!name.success) {
      return problem(c, 400, "Invalid", "Invalid namespace name");
    }
    const body = CreateNamespace.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return problem(c, 400, "Invalid", body.error.message);
    }

    const result = await core.namespaces.create(ctxOf(c), name.data, body.data);
    return result.ok ? c.json(result.value, 201) : coreError(c, result.error);
  });

  app.put("/namespaces/:ns", async (c) => {
    const name = NamespaceName.safeParse(c.req.param("ns"));
    if (!name.success) {
      return problem(c, 404, "NotFound", "Namespace not found");
    }
    const body = UpdateNamespace.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return problem(c, 400, "Invalid", body.error.message);
    }

    const result = await core.namespaces.update(ctxOf(c), name.data, body.data);
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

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

  app.delete("/namespaces/:ns", async (c) => {
    const result = await core.namespaces.delete(ctxOf(c), c.req.param("ns"));
    return result.ok ? c.body(null, 204) : coreError(c, result.error);
  });

  return app;
};
