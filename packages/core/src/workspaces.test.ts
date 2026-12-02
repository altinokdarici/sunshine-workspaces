import { describe, expect, it } from "vitest";
import { createCore } from "./index.js";

const ctx = { requestId: "test" };
const setup = async () => {
  const core = createCore({ now: () => new Date("2026-01-01T00:00:00Z") });
  await core.namespaces.create(ctx, "team-a", {});
  return core;
};

describe("workspaces.create", () => {
  it("creates a ready workspace with defaults", async () => {
    const core = await setup();
    const result = await core.workspaces.create(ctx, "team-a", "gh:1:pr:42", {});
    expect(result).toEqual({
      ok: true,
      value: {
        key: "gh:1:pr:42",
        state: "ready",
        image: "default",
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
    const result = await core.workspaces.create(ctx, "team-a", "w", { ttl: "P1DT2H30M" });
    expect(result.ok && result.value.expiresAt).toBe("2026-01-02T02:30:00.000Z");
  });

  it("returns NotFound for an unknown namespace", async () => {
    const core = await setup();
    const result = await core.workspaces.create(ctx, "missing", "w", {});
    expect(result).toMatchObject({ ok: false, error: { kind: "NotFound" } });
  });

  it("returns Conflict when the key exists", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    const result = await core.workspaces.create(ctx, "team-a", "w", {});
    expect(result).toMatchObject({ ok: false, error: { kind: "Conflict" } });
  });

  it("keeps the same key separate across namespaces", async () => {
    const core = await setup();
    await core.namespaces.create(ctx, "team-b", {});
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
      value: { key: "w" },
    });
  });

  it("returns NotFound for an unknown key or namespace", async () => {
    const core = await setup();
    await core.workspaces.create(ctx, "team-a", "w", {});
    expect(await core.workspaces.get(ctx, "team-a", "x")).toMatchObject({ ok: false });
    expect(await core.workspaces.get(ctx, "missing", "w")).toMatchObject({ ok: false });
  });
});
