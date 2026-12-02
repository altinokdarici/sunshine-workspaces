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

  it("preserves files across hibernate/resume", async () => {
    const rt = createFakeRuntime();
    const ref = await rt.create(spec);
    await rt.exec(ref, [
      "write",
      "/a",
      "data",
    ]);
    const snap = await rt.hibernate?.(ref);
    if (!snap) {
      throw new Error("hibernate missing");
    }
    await expect(
      rt.exec(ref, [
        "cat",
        "/a",
      ]),
    ).rejects.toThrow();
    const resumed = await rt.resume?.(snap, spec);
    if (!resumed) {
      throw new Error("resume missing");
    }
    expect(
      (
        await rt.exec(resumed, [
          "cat",
          "/a",
        ])
      ).stdout,
    ).toBe("data");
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
