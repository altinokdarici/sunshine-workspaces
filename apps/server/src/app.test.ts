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
const make = () =>
  createApp(
    createCore({
      namespaces: [
        "team-a",
        "team-b",
      ].map((name) => ({
        name,
        labels: {
          team: name.slice(-1),
        },
        defaultTtl: "P14D",
        box: {
          type: "fake",
          image: "fake",
        },
      })),
    }),
  );

describe("GET /api/v1/namespaces/:ns", () => {
  it("returns the declared namespace", async () => {
    const app = make();
    const res = await app.request("/api/v1/namespaces/team-a");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      name: "team-a",
      labels: {
        team: "a",
      },
      defaultTtl: "P14D",
      box: {
        type: "fake",
      },
      workspaceCount: 0,
    });
  });

  it("returns 404 when undeclared", async () => {
    const res = await make().request("/api/v1/namespaces/missing");
    expect(res.status).toBe(404);
  });
});

describe("GET /api/v1/namespaces", () => {
  it("lists namespaces with a cursor", async () => {
    const app = make();
    const res = await app.request("/api/v1/namespaces?limit=1");
    expect(await res.json()).toMatchObject({
      items: [
        {
          name: "team-a",
        },
      ],
      nextCursor: "team-a",
    });
  });

  it("returns 400 for an invalid limit", async () => {
    const res = await make().request("/api/v1/namespaces?limit=0");
    expect(res.status).toBe(400);
  });

  it("does not allow creating namespaces", async () => {
    const res = await post(make(), "/api/v1/namespaces/new");
    expect(res.status).toBe(404);
  });
});

describe("POST /api/v1/namespaces/:ns/workspaces/:key", () => {
  it("creates a workspace", async () => {
    const app = make();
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
    const app = make();
    const res = await post(app, "/api/v1/namespaces/missing/workspaces/w");
    expect(res.status).toBe(404);
  });

  it("returns 409 when the key exists", async () => {
    const app = make();
    await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    const res = await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    expect(res.status).toBe(409);
  });

  it("returns 400 for an invalid ttl", async () => {
    const app = make();
    const res = await post(app, "/api/v1/namespaces/team-a/workspaces/w", {
      ttl: "14 days",
    });
    expect(res.status).toBe(400);
  });
});

describe("GET /api/v1/namespaces/:ns/workspaces/:key", () => {
  it("returns the workspace", async () => {
    const app = make();
    await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    const res = await app.request("/api/v1/namespaces/team-a/workspaces/w");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      key: "w",
      state: "ready",
    });
  });

  it("returns 404 when missing", async () => {
    const app = make();
    const res = await app.request("/api/v1/namespaces/team-a/workspaces/w");
    expect(res.status).toBe(404);
  });
});

describe("GET /api/v1/namespaces/:ns/workspaces", () => {
  it("lists summaries with filters", async () => {
    const app = make();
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
    const app = make();
    const res = await app.request("/api/v1/namespaces/team-a/workspaces?limit=201");
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/v1/namespaces/:ns/workspaces/:key", () => {
  it("updates the workspace", async () => {
    const app = make();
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
    const app = make();
    const res = await send(app, "PUT", "/api/v1/namespaces/team-a/workspaces/w", {});
    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/v1/namespaces/:ns/workspaces/:key", () => {
  it("returns 204 then 404", async () => {
    const app = make();
    await post(app, "/api/v1/namespaces/team-a/workspaces/w");
    const res = await send(app, "DELETE", "/api/v1/namespaces/team-a/workspaces/w");
    expect(res.status).toBe(204);
    expect((await send(app, "DELETE", "/api/v1/namespaces/team-a/workspaces/w")).status).toBe(404);
  });
});
