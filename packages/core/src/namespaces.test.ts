import { describe, expect, it } from "vitest";
import { createCore } from "./index.js";

const ctx = {
  requestId: "test",
};
const setup = () =>
  createCore({
    now: () => new Date("2026-01-01T00:00:00Z"),
  });

describe("namespaces.create", () => {
  it("creates a namespace", async () => {
    const core = setup();
    const result = await core.namespaces.create(ctx, "team-a", {
      labels: {
        env: "dev",
      },
    });
    expect(result).toEqual({
      ok: true,
      value: {
        name: "team-a",
        labels: {
          env: "dev",
        },
        workspaceCount: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    });
  });

  it("returns Conflict when the namespace exists", async () => {
    const core = setup();
    await core.namespaces.create(ctx, "team-a", {});
    const result = await core.namespaces.create(ctx, "team-a", {});
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: "Conflict",
      },
    });
  });
});

describe("namespaces.update", () => {
  it("replaces labels", async () => {
    const core = setup();
    await core.namespaces.create(ctx, "team-a", {
      labels: {
        a: "1",
      },
    });
    const result = await core.namespaces.update(ctx, "team-a", {
      labels: {
        b: "2",
      },
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        name: "team-a",
        labels: {
          b: "2",
        },
      },
    });
  });

  it("returns NotFound when missing", async () => {
    const core = setup();
    const result = await core.namespaces.update(ctx, "missing", {});
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: "NotFound",
      },
    });
  });
});

describe("namespaces.get", () => {
  it("returns the namespace", async () => {
    const core = setup();
    await core.namespaces.create(ctx, "team-a", {});
    expect(await core.namespaces.get(ctx, "team-a")).toMatchObject({
      ok: true,
      value: {
        name: "team-a",
      },
    });
  });

  it("returns NotFound when missing", async () => {
    const core = setup();
    const result = await core.namespaces.get(ctx, "missing");
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: "NotFound",
      },
    });
  });
});

describe("namespaces.list", () => {
  it("pages through namespaces sorted by name", async () => {
    const core = setup();
    for (const name of [
      "c",
      "a",
      "b",
    ]) {
      await core.namespaces.create(ctx, name, {});
    }
    const first = await core.namespaces.list(ctx, {
      limit: 2,
    });
    expect(first).toMatchObject({
      ok: true,
      value: {
        nextCursor: "b",
      },
    });
    expect(first.ok && first.value.items.map((n) => n.name)).toEqual([
      "a",
      "b",
    ]);

    const second = await core.namespaces.list(ctx, {
      cursor: "b",
      limit: 2,
    });
    expect(second.ok && second.value).toEqual({
      items: [
        expect.objectContaining({
          name: "c",
        }),
      ],
    });
  });
});

describe("namespaces.delete", () => {
  it("deletes the namespace", async () => {
    const core = setup();
    await core.namespaces.create(ctx, "team-a", {});
    expect(await core.namespaces.delete(ctx, "team-a")).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await core.namespaces.get(ctx, "team-a")).toMatchObject({
      ok: false,
    });
  });

  it("returns NotFound when missing", async () => {
    const core = setup();
    const result = await core.namespaces.delete(ctx, "missing");
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: "NotFound",
      },
    });
  });
});
