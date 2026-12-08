import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { createDockerRuntime } from "./index.js";

const sh = (ref: string, script: string) =>
  execFileSync(
    "docker",
    [
      "exec",
      ref,
      "sh",
      "-c",
      script,
    ],
    {
      encoding: "utf8",
    },
  );

describe.skipIf(process.env.WORKSPACES_DOCKER_TESTS !== "1")("docker runtime (integration)", () => {
  const rt = createDockerRuntime();
  const spec = {
    namespace: "it-test",
    key: `k${Date.now()}`,
    image: "alpine:3",
  };
  const created: string[] = [];

  afterAll(async () => {
    for (const ref of created) {
      await rt.destroy(ref);
    }
  });

  it("creates and destroys", {
    timeout: 120_000,
  }, async () => {
    const ref = await rt.create(spec);
    created.push(ref);
    expect(sh(ref, "echo out")).toBe("out\n");

    await rt.destroy(ref);
    await rt.destroy(ref);
  });

  it("hibernates to a snapshot image, resumes from it and destroys both", {
    timeout: 180_000,
  }, async () => {
    const ref = await rt.create({
      ...spec,
      key: `${spec.key}-h`,
      env: {
        HELLO: "world",
      },
    });
    created.push(ref);
    sh(ref, "echo kept > /kept");
    const snap1 = await rt.hibernate(ref);
    expect(snap1).toMatch(/^workspaces-snapshot\/.+:1$/);
    expect(() => sh(ref, "true")).toThrow();

    const box1 = await rt.resume(snap1);
    created.push(box1);
    expect(sh(box1, 'cat /kept; echo "$HELLO"')).toBe("kept\nworld\n");

    const snap2 = await rt.hibernate(box1);
    expect(snap2).toBe(snap1.replace(/:1$/, ":2"));
    const box2 = await rt.resume(snap2);
    created.push(box2);
    // The first snapshot went once the second existed.
    expect(await rt.resume(snap1).catch(() => "gone")).toBe("gone");

    await rt.destroy(box2);
    expect(await rt.resume(snap2).catch(() => "gone")).toBe("gone");
  });
});
