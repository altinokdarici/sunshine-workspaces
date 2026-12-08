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

const docker = (...args: string[]) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: [
      "ignore",
      "pipe",
      "pipe",
    ],
  });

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

  it("hibernates by stopping, resumes the same container and reruns its command", {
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
    const started1 = docker("inspect", "-f", "{{.State.StartedAt}}", ref);
    expect(await rt.hibernate(ref)).toBe(ref);
    expect(docker("inspect", "-f", "{{.State.Running}}", ref)).toBe("false\n");

    expect(await rt.resume(ref)).toBe(ref);
    expect(sh(ref, 'cat /kept; echo "$HELLO"')).toBe("kept\nworld\n");
    expect(docker("inspect", "-f", "{{.State.StartedAt}}", ref)).not.toBe(started1);

    await rt.destroy(ref);
    await rt.destroy(ref);
    expect(() => docker("inspect", ref)).toThrow();
  });
});
