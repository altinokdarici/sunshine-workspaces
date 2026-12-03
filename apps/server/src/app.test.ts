import { createCore } from "@workspaces/core";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

const send = (app: ReturnType<typeof createApp>, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const post = (app: ReturnType<typeof createApp>, path: string, body?: unknown) =>
  send(app, "POST", path, body);

describe("POST /api/v1/namespaces/:ns", () => {
  it("creates a namespace", async () => {
    const app = createApp(createCore());
    const res = await post(app, "/api/v1/namespaces/team-a", {
      labels: {
        env: "dev",
      },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      name: "team-a",
      labels: {
        env: "dev",
      },
    });
  });

  it("accepts an empty body", async () => {
    const app = createApp(createCore());
    const res = await post(app, "/api/v1/namespaces/team-a");
    expect(res.status).toBe(201);
  });

  it("returns 409 problem+json when it exists", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    const res = await post(app, "/api/v1/namespaces/team-a");
    expect(res.status).toBe(409);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("returns 400 for an invalid name", async () => {
    const app = createApp(createCore());
    const res = await post(app, "/api/v1/namespaces/Team_A");
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/v1/namespaces/:ns", () => {
  it("replaces labels", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a", {
      labels: {
        a: "1",
      },
    });
    const res = await send(app, "PUT", "/api/v1/namespaces/team-a", {
      labels: {
        b: "2",
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      labels: {
        b: "2",
      },
    });
  });

  it("returns 404 when missing", async () => {
    const app = createApp(createCore());
    const res = await send(app, "PUT", "/api/v1/namespaces/missing", {});
    expect(res.status).toBe(404);
  });
});

describe("GET /api/v1/namespaces/:ns", () => {
  it("returns the namespace", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    const res = await app.request("/api/v1/namespaces/team-a");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      name: "team-a",
    });
  });

  it("returns 404 when missing", async () => {
    const app = createApp(createCore());
    const res = await app.request("/api/v1/namespaces/missing");
    expect(res.status).toBe(404);
  });
});

describe("GET /api/v1/namespaces", () => {
  it("lists namespaces with a cursor", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/a");
    await post(app, "/api/v1/namespaces/b");
    const res = await app.request("/api/v1/namespaces?limit=1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      items: [
        {
          name: "a",
        },
      ],
      nextCursor: "a",
    });
  });

  it("returns 400 for an invalid limit", async () => {
    const app = createApp(createCore());
    const res = await app.request("/api/v1/namespaces?limit=0");
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/v1/namespaces/:ns", () => {
  it("returns 204 and removes the namespace", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    const res = await app.request("/api/v1/namespaces/team-a", {
      method: "DELETE",
    });
    expect(res.status).toBe(204);
    expect((await app.request("/api/v1/namespaces/team-a")).status).toBe(404);
  });

  it("returns 404 when missing", async () => {
    const app = createApp(createCore());
    const res = await app.request("/api/v1/namespaces/missing", {
      method: "DELETE",
    });
    expect(res.status).toBe(404);
  });
});

describe("POST /api/v1/namespaces/:ns/workspaces/:key", () => {
  it("creates a workspace", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    const res = await post(app, "/api/v1/namespaces/team-a/workspaces/gh:1:pr:42", {
      ttl: "P1D",
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      key: "gh:1:pr:42",
      state: "ready",
      ttl: "P1D",
    });
  });

  it("returns 404 for an unknown namespace", async () => {
    const app = createApp(createCore());
    const res = await post(app, "/api/v1/namespaces/missing/workspaces/w");
    expect(res.status).toBe(404);
  });

  it("returns 409 when the key exists", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    const res = await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    expect(res.status).toBe(409);
  });

  it("returns 400 for an invalid ttl", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    const res = await post(app, "/api/v1/namespaces/team-a/workspaces/w", {
      ttl: "14 days",
    });
    expect(res.status).toBe(400);
  });
});

describe("GET /api/v1/namespaces/:ns/workspaces/:key", () => {
  it("returns the workspace", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    const res = await app.request("/api/v1/namespaces/team-a/workspaces/w");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      key: "w",
      state: "ready",
    });
  });

  it("returns 404 when missing", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    const res = await app.request("/api/v1/namespaces/team-a/workspaces/w");
    expect(res.status).toBe(404);
  });
});

describe("GET /api/v1/namespaces/:ns/workspaces", () => {
  it("lists summaries with filters", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    await post(app, "/api/v1/namespaces/team-a/workspaces/a", {
      labels: {
        env: "dev",
      },
    });
    await post(app, "/api/v1/namespaces/team-a/workspaces/b", {
      labels: {
        env: "prod",
      },
    });
    const res = await app.request("/api/v1/namespaces/team-a/workspaces?label=env%3Ddev");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      items: [
        expect.objectContaining({
          key: "a",
        }),
      ],
    });
    expect(body.items[0]).not.toHaveProperty("image");
  });

  it("returns 400 for a limit over 200", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    const res = await app.request("/api/v1/namespaces/team-a/workspaces?limit=201");
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/v1/namespaces/:ns/workspaces/:key", () => {
  it("updates the workspace", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    const res = await send(app, "PUT", "/api/v1/namespaces/team-a/workspaces/w", {
      ttl: "PT1H",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ttl: "PT1H",
    });
  });

  it("returns 404 when missing", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    const res = await send(app, "PUT", "/api/v1/namespaces/team-a/workspaces/w", {});
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/v1/namespaces/:ns/workspaces/:key", () => {
  it("returns 202 then 404", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    const res = await send(app, "DELETE", "/api/v1/namespaces/team-a/workspaces/w");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({
      key: "w",
      state: "deleting",
    });
    expect((await send(app, "DELETE", "/api/v1/namespaces/team-a/workspaces/w")).status).toBe(404);
  });

  it("lets a namespace be deleted once empty", async () => {
    const app = createApp(createCore());
    await post(app, "/api/v1/namespaces/team-a");
    await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    expect((await send(app, "DELETE", "/api/v1/namespaces/team-a")).status).toBe(409);
    await send(app, "DELETE", "/api/v1/namespaces/team-a/workspaces/w");
    expect((await send(app, "DELETE", "/api/v1/namespaces/team-a")).status).toBe(204);
  });
});
