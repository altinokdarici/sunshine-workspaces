import {
  MessageResult,
  NextMessageQuery,
  SendMessage,
  SessionEvents,
  SessionQuery,
} from "@workspaces/contract";
import type { Core } from "@workspaces/core";
import { Hono } from "hono";
import { coreError, ctxOf, problem } from "./http.js";

/** Public message routes, under `/api/v1`. */
export const messageRoutes = (core: Core) => {
  const app = new Hono();

  app.post("/namespaces/:ns/workspaces/:key/messages", async (c) => {
    const body = SendMessage.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return problem(c, 400, "Invalid", body.error.message);
    }
    const result = await core.messages.send(
      ctxOf(c),
      c.req.param("ns"),
      c.req.param("key"),
      body.data,
    );
    return result.ok ? c.json(result.value, 201) : coreError(c, result.error);
  });

  app.get("/namespaces/:ns/workspaces/:key/messages", async (c) => {
    const result = await core.messages.list(ctxOf(c), c.req.param("ns"), c.req.param("key"));
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  app.get("/namespaces/:ns/workspaces/:key/session", async (c) => {
    const query = SessionQuery.safeParse(c.req.query());
    if (!query.success) {
      return problem(c, 400, "Invalid", query.error.message);
    }
    const result = await core.messages.session(
      ctxOf(c),
      c.req.param("ns"),
      c.req.param("key"),
      query.data.offset,
    );
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  return app;
};

/** Agent host routes, under `/internal/v1`. Every call needs the workspace's box token. */
export const internalRoutes = (core: Core) => {
  const app = new Hono();
  const base = "/namespaces/:ns/workspaces/:key";

  app.use(`${base}/*`, async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : undefined;
    const auth = await core.messages.authorize(
      ctxOf(c),
      c.req.param("ns") ?? "",
      c.req.param("key") ?? "",
      token,
    );
    return auth.ok ? next() : coreError(c, auth.error);
  });

  app.get(`${base}/messages/next`, async (c) => {
    const query = NextMessageQuery.safeParse(c.req.query());
    if (!query.success) {
      return problem(c, 400, "Invalid", query.error.message);
    }
    const result = await core.messages.next(
      ctxOf(c),
      c.req.param("ns"),
      c.req.param("key"),
      query.data.wait * 1000,
    );
    if (!result.ok) {
      return coreError(c, result.error);
    }
    return result.value ? c.json(result.value) : c.body(null, 204);
  });

  app.post(`${base}/events`, async (c) => {
    const body = SessionEvents.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return problem(c, 400, "Invalid", body.error.message);
    }
    const result = await core.messages.appendEvents(
      ctxOf(c),
      c.req.param("ns"),
      c.req.param("key"),
      body.data.lines,
    );
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  app.post(`${base}/messages/:id/heartbeat`, async (c) => {
    const result = await core.messages.heartbeat(
      ctxOf(c),
      c.req.param("ns"),
      c.req.param("key"),
      c.req.param("id"),
    );
    return result.ok ? c.body(null, 204) : coreError(c, result.error);
  });

  app.get(`${base}/messages/:id/github-token`, async (c) => {
    const result = await core.github.token(
      ctxOf(c),
      c.req.param("ns"),
      c.req.param("key"),
      c.req.param("id"),
    );
    return result.ok
      ? c.json(result.value, 200, {
          "cache-control": "no-store",
        })
      : coreError(c, result.error);
  });

  app.post(`${base}/messages/:id/result`, async (c) => {
    const body = MessageResult.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) {
      return problem(c, 400, "Invalid", body.error.message);
    }
    const result = await core.messages.complete(
      ctxOf(c),
      c.req.param("ns"),
      c.req.param("key"),
      c.req.param("id"),
      body.data,
    );
    return result.ok ? c.json(result.value) : coreError(c, result.error);
  });

  return app;
};
