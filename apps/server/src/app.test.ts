import { createCore } from "@workspaces/core";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

const post = (app: ReturnType<typeof createApp>, path: string, body?: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("POST /v1/namespaces/:ns", () => {
  it("creates a namespace", async () => {
    const app = createApp(createCore());
    const res = await post(app, "/v1/namespaces/team-a", { labels: { env: "dev" } });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ name: "team-a", labels: { env: "dev" } });
  });

  it("accepts an empty body", async () => {
    const app = createApp(createCore());
    const res = await post(app, "/v1/namespaces/team-a");
    expect(res.status).toBe(201);
  });

  it("returns 409 problem+json when it exists", async () => {
    const app = createApp(createCore());
    await post(app, "/v1/namespaces/team-a");
    const res = await post(app, "/v1/namespaces/team-a");
    expect(res.status).toBe(409);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("returns 400 for an invalid name", async () => {
    const app = createApp(createCore());
    const res = await post(app, "/v1/namespaces/Team_A");
    expect(res.status).toBe(400);
  });
});
