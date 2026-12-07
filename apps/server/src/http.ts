import { randomUUID } from "node:crypto";
import type { Problem } from "@workspaces/contract";
import type { CoreError, Ctx } from "@workspaces/core";
import type { Context } from "hono";

const statusByKind = {
  Conflict: 409,
  NotFound: 404,
  Unauthorized: 401,
  Unavailable: 503,
} as const satisfies Record<CoreError["kind"], number>;

export const problem = (c: Context, status: number, title: string, detail?: string) => {
  const body: Problem = {
    type: "about:blank",
    title,
    status,
    ...(detail
      ? {
          detail,
        }
      : {}),
  };
  return c.body(JSON.stringify(body), status as 400, {
    "content-type": "application/problem+json",
  });
};

export const coreError = (c: Context, error: CoreError) =>
  problem(c, statusByKind[error.kind], error.kind, error.message);

export const ctxOf = (c: Context): Ctx => ({
  requestId: c.req.header("x-request-id") ?? randomUUID(),
  signal: c.req.raw.signal,
});
