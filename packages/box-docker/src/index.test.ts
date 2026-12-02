import { afterAll, describe, expect, it } from "vitest";
import { createDockerRuntime, demux } from "./index.js";

describe("demux", () => {
  it("splits stdout and stderr frames", () => {
    const frame = (type: number, s: string) => {
      const body = Buffer.from(s);
      const head = Buffer.alloc(8);
      head[0] = type;
      head.writeUInt32BE(body.length, 4);
      return Buffer.concat([
        head,
        body,
      ]);
    };
    expect(
      demux(
        Buffer.concat([
          frame(1, "a"),
          frame(2, "err"),
          frame(1, "b"),
        ]),
      ),
    ).toEqual({
      stdout: "ab",
      stderr: "err",
    });
  });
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

  it("creates, execs and destroys", {
    timeout: 120_000,
  }, async () => {
    const ref = await rt.create(spec);
    created.push(ref);
    const res = await rt.exec(ref, [
      "sh",
      "-c",
      "echo out; echo err >&2; exit 3",
    ]);
    expect(res).toEqual({
      exitCode: 3,
      stdout: "out\n",
      stderr: "err\n",
    });

    await rt.destroy(ref);
    await rt.destroy(ref);
  });
});
