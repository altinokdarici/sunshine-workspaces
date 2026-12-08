import { createFakeRuntime } from "@workspaces/box";
import { createMemoryStore } from "@workspaces/store";
import { describe, expect, it } from "vitest";
import { createCore, createStore, type NamespaceDef } from "./index.js";

const ctx = {
  requestId: "test",
};
const ns = (name: string, extra: Partial<NamespaceDef> = {}): NamespaceDef => ({
  name,
  labels: {},
  defaultTtl: "P14D",
  box: {
    type: "fake",
    image: "img:1",
  },
  ...extra,
});
const namespaces = [
  ns("team-a"),
  ns("team-b"),
];
const setup = async () =>
  createCore({
    now: () => new Date("2026-01-01T00:00:00Z"),
    namespaces,
  });

describe("workspaces.create", () => {
  it("creates a ready workspace with defaults", async () => {
    const core = await setup();
    const result = await core.workspaces.create(ctx, "team-a", "gh:1:pr:42", {});
    expect(result).toEqual({
      ok: true,
      value: {
        key: "gh:1:pr:42",
        state: "ready",
        image: "img:1",
        ttl: "P14D",
        labels: {},
        pendingMessages: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        lastActiveAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-01-15T00:00:00.000Z",
      },
    });
  });

  it("computes expiresAt from ttl", async () => {
    const core = await setup();
    const result = await core.workspaces.create(ctx, "team-a", "w", {
      ttl: "P1DT2H30M",
    });
    expect(result.ok && result.value.expiresAt).toBe("2026-01-02T02:30:00.000Z");
  });

  it("uses the namespace defaultTtl when ttl is omitted", async () => {
    const core = createCore({
      now: () => new Date("2026-01-01T00:00:00Z"),
      namespaces: [
        ns("short", {
          defaultTtl: "PT1H",
        }),
      ],
    });
    const result = await core.workspaces.create(ctx, "short", "w", {});
    expect(result.ok && result.value).toMatchObject({
      ttl: "PT1H",
      expiresAt: "2026-01-01T01:00:00.000Z",
    });
  });

  it("returns NotFound for an undeclared namespace", async () => {
    const core = await setup();
    const result = await core.workspaces.create(ctx, "missing", "w", {});
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: "NotFound",
      },
    });
  });

  it("returns Conflict when the key exists", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    const result = await core.workspaces.create(ctx, "team-a", "w", {});
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: "Conflict",
      },
    });
  });

  it("keeps the same key separate across namespaces", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    const result = await core.workspaces.create(ctx, "team-b", "w", {});
    expect(result.ok).toBe(true);
  });
});

describe("workspaces.get", () => {
  it("returns the workspace", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    expect(await core.workspaces.get(ctx, "team-a", "w")).toMatchObject({
      ok: true,
      value: {
        key: "w",
      },
    });
  });

  it("returns NotFound for an unknown key or namespace", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    expect(await core.workspaces.get(ctx, "team-a", "x")).toMatchObject({
      ok: false,
    });
    expect(await core.workspaces.get(ctx, "missing", "w")).toMatchObject({
      ok: false,
    });
  });
});

describe("workspaces.list", () => {
  it("pages through workspaces sorted by key", async () => {
    const core = await setup();
    for (const key of [
      "c",
      "a",
      "b",
    ]) {
      await core.workspaces.create(ctx, "team-a", key, {});
    }
    const first = await core.workspaces.list(ctx, "team-a", {
      limit: 2,
    });
    expect(first.ok && first.value.items.map((w) => w.key)).toEqual([
      "a",
      "b",
    ]);
    expect(first.ok && first.value.nextCursor).toBe("b");

    const second = await core.workspaces.list(ctx, "team-a", {
      cursor: "b",
      limit: 2,
    });
    expect(second.ok && second.value.items.map((w) => w.key)).toEqual([
      "c",
    ]);
    expect(second.ok && second.value.nextCursor).toBeUndefined();
  });

  it("filters by prefix and labels", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "gh:1", {
      labels: {
        env: "dev",
        team: "x",
      },
    });
    await core.workspaces.create(ctx, "team-a", "gh:2", {
      labels: {
        env: "prod",
      },
    });
    await core.workspaces.create(ctx, "team-a", "ado:1", {
      labels: {
        env: "dev",
      },
    });
    const result = await core.workspaces.list(ctx, "team-a", {
      prefix: "gh:",
      label: [
        "env=dev",
      ],
      limit: 50,
    });
    expect(result.ok && result.value.items.map((w) => w.key)).toEqual([
      "gh:1",
    ]);
  });

  it("only lists the namespace's own workspaces", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-b", "w", {});
    const result = await core.workspaces.list(ctx, "team-a", {
      limit: 50,
    });
    expect(result).toEqual({
      ok: true,
      value: {
        items: [],
      },
    });
  });

  it("returns NotFound for an unknown namespace", async () => {
    const core = await setup();
    const result = await core.workspaces.list(ctx, "missing", {
      limit: 50,
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: "NotFound",
      },
    });
  });
});

describe("workspaces.update", () => {
  it("replaces labels and recomputes expiresAt from a new ttl", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {
      labels: {
        a: "1",
      },
    });
    const result = await core.workspaces.update(ctx, "team-a", "w", {
      ttl: "P1D",
      labels: {
        b: "2",
      },
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        ttl: "P1D",
        labels: {
          b: "2",
        },
        expiresAt: "2026-01-02T00:00:00.000Z",
      },
    });
  });

  it("keeps the ttl when omitted", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {
      ttl: "P3D",
    });
    const result = await core.workspaces.update(ctx, "team-a", "w", {});
    expect(result).toMatchObject({
      ok: true,
      value: {
        ttl: "P3D",
        labels: {},
      },
    });
  });

  it("returns NotFound when missing", async () => {
    const core = await setup();
    const result = await core.workspaces.update(ctx, "team-a", "w", {});
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: "NotFound",
      },
    });
  });
});

describe("workspaces.delete", () => {
  it("deletes the workspace", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    expect(await core.workspaces.delete(ctx, "team-a", "w")).toEqual({
      ok: true,
      value: undefined,
    });
    expect((await core.workspaces.get(ctx, "team-a", "w")).ok).toBe(false);
  });

  it("returns NotFound when missing", async () => {
    const core = await setup();
    const result = await core.workspaces.delete(ctx, "team-a", "w");
    expect(result.ok || result.error.kind).toBe("NotFound");
  });
});

describe("namespaces", () => {
  it("lists declared namespaces with workspace counts", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    const list = await core.namespaces.list(ctx, {
      limit: 1,
    });
    expect(list).toEqual({
      ok: true,
      value: {
        items: [
          {
            name: "team-a",
            labels: {},
            defaultTtl: "P14D",
            idleTimeout: "PT15M",
            box: {
              type: "fake",
              image: "img:1",
            },
            githubApp: false,
            workspaceCount: 1,
          },
        ],
        nextCursor: "team-a",
      },
    });
    expect((await core.namespaces.get(ctx, "missing")).ok).toBe(false);
  });
});

describe("workspace boxes", () => {
  const boxSetup = async (box = createFakeRuntime()) => {
    const core = createCore({
      namespaces,
      runtimeFor: () => box,
    });
    return {
      core,
      box,
    };
  };

  it("creates a box on create and destroys it on delete", async () => {
    const { core, box } = await boxSetup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    expect(
      [
        ...box.boxes.values(),
      ].map((b) => b.spec),
    ).toEqual([
      {
        namespace: "team-a",
        key: "w",
        image: "img:1",
        env: {
          WORKSPACES_TOKEN: expect.any(String),
          WORKSPACES_WORKSPACE: "team-a/w",
        },
      },
    ]);
    const got = await core.workspaces.get(ctx, "team-a", "w");
    expect(got.ok && "boxRef" in got.value).toBe(false);
    expect(got.ok && "tokenHash" in got.value).toBe(false);
    await core.workspaces.delete(ctx, "team-a", "w");
    expect(box.boxes.size).toBe(0);
  });

  it("returns Unavailable and persists nothing when the box fails", async () => {
    const box = createFakeRuntime();
    const { core } = await boxSetup({
      ...box,
      boxes: box.boxes,
      create: async () => {
        throw new Error("docker down");
      },
    });
    const result = await core.workspaces.create(ctx, "team-a", "w", {});
    expect(!result.ok && result.error.kind).toBe("Unavailable");
    expect((await core.workspaces.get(ctx, "team-a", "w")).ok).toBe(false);
  });

  it("destroys with the box settings stored at creation, even after config changes", async () => {
    const store = createStore(createMemoryStore());
    const box = createFakeRuntime();
    const before = createCore({
      store,
      namespaces,
      runtimeFor: () => box,
    });
    await before.workspaces.create(ctx, "team-a", "w", {});
    const seen: unknown[] = [];
    const after = createCore({
      store,
      namespaces: [
        ns("team-a", {
          box: {
            type: "other",
            image: "img:2",
          },
        }),
      ],
      runtimeFor: (settings) => {
        seen.push(settings);
        return box;
      },
    });
    expect((await after.workspaces.delete(ctx, "team-a", "w")).ok).toBe(true);
    expect(seen).toEqual([
      {
        type: "fake",
        image: "img:1",
      },
    ]);
    expect(box.boxes.size).toBe(0);
  });
});
