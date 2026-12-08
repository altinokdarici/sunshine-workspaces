import { describe, expect, it } from "vitest";
import { createFakeRuntime } from "./index.js";

const spec = {
  namespace: "ns",
  key: "k",
  image: "alpine:3",
};

describe("createFakeRuntime", () => {
  it("creates and execs", async () => {
    const rt = createFakeRuntime();
    const ref = await rt.create(spec);
    expect(
      await rt.exec(ref, [
        "echo",
        "hi",
      ]),
    ).toEqual({
      exitCode: 0,
      stdout: "hi\n",
      stderr: "",
    });
    expect(
      (
        await rt.exec(ref, [
          "exit",
          "3",
        ])
      ).exitCode,
    ).toBe(3);
  });

  it("keeps files per box", async () => {
    const rt = createFakeRuntime();
    const ref = await rt.create(spec);
    await rt.exec(ref, [
      "write",
      "/a",
      "data",
    ]);
    expect(
      (
        await rt.exec(ref, [
          "cat",
          "/a",
        ])
      ).stdout,
    ).toBe("data");
    await rt.destroy(ref);
    await expect(
      rt.exec(ref, [
        "cat",
        "/a",
      ]),
    ).rejects.toThrow();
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
    await rt.exec(ref, [
      "write",
      "/f",
      "kept",
    ]);
    const snap = await rt.hibernate(ref);
    expect(rt.boxes.has(ref)).toBe(false);
    const next = await rt.resume(snap);
    expect(
      (
        await rt.exec(next, [
          "cat",
          "/f",
        ])
      ).stdout,
    ).toBe("kept");
    const again = await rt.hibernate(next);
    await rt.destroy(again);
    expect(rt.snapshots.size + rt.boxes.size).toBe(0);
  });
});
