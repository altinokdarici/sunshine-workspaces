import { describe, expect, it } from "vitest";
import { createCore } from "./index.js";

const ctx = { requestId: "test" };
const setup = () => createCore({ now: () => new Date("2026-01-01T00:00:00Z") });

describe("namespaces.create", () => {
  it("creates a namespace", async () => {
    const core = setup();
    const result = await core.namespaces.create(ctx, "team-a", { labels: { env: "dev" } });
    expect(result).toEqual({
      ok: true,
      value: {
        name: "team-a",
        labels: { env: "dev" },
        workspaceCount: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    });
  });

  it("returns Conflict when the namespace exists", async () => {
    const core = setup();
    await core.namespaces.create(ctx, "team-a", {});
    const result = await core.namespaces.create(ctx, "team-a", {});
    expect(result).toMatchObject({ ok: false, error: { kind: "Conflict" } });
  });
});
