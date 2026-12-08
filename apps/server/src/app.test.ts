import { createFakeRuntime } from "@workspaces/box";
import { createCore } from "@workspaces/core";
import { describe, expect, it } from "vitest";
import { createApp, createInternalApp } from "./app.js";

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
      idleTimeout: "PT15M",
      box: {
        type: "fake",
        image: "fake",
      },
      githubApp: false,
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

describe("POST /api/v1/namespaces/:ns/workspaces/:key/hibernate and /resume", () => {
  it("returns 202 with the transitioning workspace, and 404 for unknown keys", async () => {
    const app = make();
    await post(app, "/api/v1/namespaces/team-a/workspaces/w", {});
    const h = await post(app, "/api/v1/namespaces/team-a/workspaces/w/hibernate");
    expect(h.status).toBe(202);
    expect(await h.json()).toMatchObject({
      state: "hibernating",
    });
    const missing = await post(app, "/api/v1/namespaces/team-a/workspaces/nope/resume");
    expect(missing.status).toBe(404);
  });
});

describe("GET /api/v1/namespaces/:ns/workspaces/:key/metrics", () => {
  it("returns the workspace metrics, and 404 for unknown keys", async () => {
    const app = make();
    await post(app, "/api/v1/namespaces/team-a/workspaces/w", {});
    const res = await app.request("/api/v1/namespaces/team-a/workspaces/w/metrics");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      totals: {
        messages: 0,
      },
      lifecycle: {
        state: "running",
        create: {
          count: 1,
        },
      },
    });
    const missing = await app.request("/api/v1/namespaces/team-a/workspaces/nope/metrics");
    expect(missing.status).toBe(404);
  });
});

describe("GET /api/v1/namespaces/:ns/metrics", () => {
  it("rolls up the namespace over the requested days", async () => {
    const app = make();
    await post(app, "/api/v1/namespaces/team-a/workspaces/w", {});
    const res = await app.request("/api/v1/namespaces/team-a/metrics?days=7");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      range: {
        days: 7,
      },
      workspaces: {
        total: 1,
      },
      totals: {
        messages: 0,
      },
    });
    expect(body.daily).toHaveLength(7);
  });

  it("returns 400 for unsupported days and 404 for unknown namespaces", async () => {
    const app = make();
    expect((await app.request("/api/v1/namespaces/team-a/metrics?days=12")).status).toBe(400);
    expect((await app.request("/api/v1/namespaces/nope/metrics")).status).toBe(404);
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

describe("messages", () => {
  const setup = async () => {
    const box = createFakeRuntime();
    const core = createCore({
      runtimeFor: () => box,
      pollIntervalMs: 5,
      boxEnv: {
        WORKSPACES_URL: "http://svc",
      },
    });
    const app = createApp(core);
    const internal = createInternalApp(core);
    await post(app, "/api/v1/namespaces/default/workspaces/w");
    await post(app, "/api/v1/namespaces/default/workspaces/other");
    const envs = [
      ...box.boxes.values(),
    ].map((b) => b.spec.env ?? {});
    const base = "/internal/v1/namespaces/default/workspaces/w";
    const agent = (
      method: string,
      path: string,
      body?: unknown,
      token = envs[0]?.WORKSPACES_TOKEN,
    ) =>
      internal.request(`${base}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return {
      app,
      agent,
      envs,
    };
  };

  it("passes the box its env", async () => {
    const { envs } = await setup();
    expect(envs[0]).toMatchObject({
      WORKSPACES_URL: "http://svc",
      WORKSPACES_WORKSPACE: "default/w",
    });
    expect(envs[0]?.WORKSPACES_TOKEN).toMatch(/.{20,}/);
  });

  it("guards github-token with the box token and 404s without a GitHub App", async () => {
    const { agent } = await setup();
    const path = "/messages/m1/github-token";
    expect((await agent("GET", path, undefined, "wrong")).status).toBe(401);
    const res = await agent("GET", path);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("queues, claims and completes messages in order", async () => {
    const { app, agent } = await setup();
    const first = await post(app, "/api/v1/namespaces/default/workspaces/w/messages", {
      text: "one",
    });
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({
      text: "one",
      status: "queued",
    });
    await post(app, "/api/v1/namespaces/default/workspaces/w/messages", {
      text: "two",
    });

    const claimed = await (await agent("GET", "/messages/next")).json();
    expect(claimed).toMatchObject({
      text: "one",
      status: "running",
    });
    // A restarted host gets the running message again.
    expect(await (await agent("GET", "/messages/next")).json()).toMatchObject({
      id: claimed.id,
    });
    expect(
      (
        await agent("POST", `/messages/${claimed.id}/result`, {
          answer: "hi",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await agent("POST", `/messages/${claimed.id}/result`, {
          answer: "again",
        })
      ).status,
    ).toBe(409);

    const second = await (await agent("GET", "/messages/next")).json();
    await agent("POST", `/messages/${second.id}/result`, {
      error: "boom",
    });

    const list = await (
      await app.request("/api/v1/namespaces/default/workspaces/w/messages")
    ).json();
    expect(list.items.map((m: { status: string }) => m.status)).toEqual([
      "done",
      "failed",
    ]);
    expect(list.items[0]).toMatchObject({
      text: "one",
      answer: "hi",
    });
    expect(list.items[1]).toMatchObject({
      text: "two",
      error: "boom",
    });
  });

  it("returns 204 when nothing arrives before the wait ends", async () => {
    const { agent } = await setup();
    expect((await agent("GET", "/messages/next?wait=0")).status).toBe(204);
  });

  it("rejects a missing token or another workspace's token", async () => {
    const { agent, envs } = await setup();
    expect((await agent("GET", "/messages/next", undefined, "nope")).status).toBe(401);
    expect(
      (await agent("GET", "/messages/next", undefined, envs[1]?.WORKSPACES_TOKEN)).status,
    ).toBe(401);
  });

  it("deletes messages with the workspace", async () => {
    const { app } = await setup();
    await post(app, "/api/v1/namespaces/default/workspaces/w/messages", {
      text: "one",
    });
    await send(app, "DELETE", "/api/v1/namespaces/default/workspaces/w");
    await post(app, "/api/v1/namespaces/default/workspaces/w");
    const list = await (
      await app.request("/api/v1/namespaces/default/workspaces/w/messages")
    ).json();
    expect(list.items).toEqual([]);
  });
});
