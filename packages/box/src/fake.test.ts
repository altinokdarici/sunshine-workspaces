import { describe, expect, it } from "vitest";
import { createFakeRuntime } from "./index.js";

const spec = {
  namespace: "ns",
  key: "k",
  image: "alpine:3",
};

describe("createFakeRuntime", () => {
  it("keeps files per box and drops them on destroy", async () => {
    const rt = createFakeRuntime();
    const ref = await rt.create(spec);
    const other = await rt.create(spec);
    rt.files(ref).set("/a", "data");
    expect(rt.files(ref).get("/a")).toBe("data");
    expect(rt.files(other).has("/a")).toBe(false);
    await rt.destroy(ref);
    expect(() => rt.files(ref)).toThrow();
  });

  it("destroy is idempotent", async () => {
    const rt = createFakeRuntime();
    const ref = await rt.create(spec);
    await rt.destroy(ref);
    await rt.destroy(ref);
    await rt.destroy("never-existed");
    expect(rt.boxes.size).toBe(0);
  });
});

describe("fake hibernate and resume", () => {
  it("keeps files across a cycle and destroys snapshots", async () => {
    const rt = createFakeRuntime();
    const ref = await rt.create(spec);
    rt.files(ref).set("/f", "kept");
    const snap = await rt.hibernate(ref);
    expect(rt.boxes.has(ref)).toBe(false);
    const next = await rt.resume(snap);
    expect(rt.files(next).get("/f")).toBe("kept");
    const again = await rt.hibernate(next);
    await rt.destroy(again);
    expect(rt.snapshots.size + rt.boxes.size).toBe(0);
  });
});
