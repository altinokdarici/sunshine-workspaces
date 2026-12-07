import { request } from "node:http";
import type { BoxRef, BoxRuntime, BoxSpec, ExecResult } from "@workspaces/box";
import { z } from "zod";

export const DEFAULT_SOCKET_PATH = "/var/run/docker.sock";

/** Config settings for a Docker box. */
export const DockerBoxSettings = z.strictObject({
  type: z.literal("docker"),
  image: z.string().min(1),
  socketPath: z.string().min(1).optional(),
  /** Docker network mode, e.g. "host" when boxes can't reach the service over the bridge. */
  network: z.string().min(1).optional(),
});
export type DockerBoxSettings = z.infer<typeof DockerBoxSettings>;

export type DockerRuntimeOptions = {
  socketPath?: string;
  network?: string | undefined;
};

const MANAGED = "workspaces.managed";

type Response = {
  status: number;
  body: Buffer;
};

/** Splits Docker's multiplexed attach stream (8-byte frame headers) into stdout/stderr. */
export const demux = (
  buf: Buffer,
): {
  stdout: string;
  stderr: string;
} => {
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const type = buf[i];
    const size = buf.readUInt32BE(i + 4);
    const chunk = buf.subarray(i + 8, i + 8 + size);
    (type === 2 ? err : out).push(chunk);
    i += 8 + size;
  }
  return {
    stdout: Buffer.concat(out).toString("utf8"),
    stderr: Buffer.concat(err).toString("utf8"),
  };
};

export const createDockerRuntime = ({
  socketPath = DEFAULT_SOCKET_PATH,
  network,
}: DockerRuntimeOptions = {}): BoxRuntime => {
  const call = (method: string, path: string, body?: unknown): Promise<Response> =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const req = request(
        {
          socketPath,
          method,
          path,
          headers: payload
            ? {
                "content-type": "application/json",
                "content-length": payload.length,
              }
            : {},
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks),
            }),
          );
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(payload);
    });

  const json = async <T>(
    method: string,
    path: string,
    body?: unknown,
    allow404 = false,
  ): Promise<T | undefined> => {
    const res = await call(method, path, body);
    if (res.status === 404 && allow404) {
      return undefined;
    }
    if (res.status >= 400) {
      throw new Error(`docker ${method} ${path}: ${res.status} ${res.body.toString("utf8")}`);
    }
    return res.body.length ? (JSON.parse(res.body.toString("utf8")) as T) : (undefined as T);
  };

  type Labels = Record<string, string> | null | undefined;
  const isManaged = (labels: Labels) => labels?.[MANAGED] === "true";

  const inspectContainer = (id: string) =>
    json<{
      Id: string;
      Config: {
        Labels: Labels;
      };
    }>("GET", `/containers/${encodeURIComponent(id)}/json`, undefined, true);
  const inspectImage = (name: string) =>
    json<{
      Id: string;
      Config: {
        Labels: Labels;
      };
    }>("GET", `/images/${encodeURIComponent(name)}/json`, undefined, true);

  const removeContainer = async (id: string) => {
    const info = await inspectContainer(id);
    if (!info) {
      return undefined;
    }
    if (!isManaged(info.Config.Labels)) {
      throw new Error(`refusing to remove unmanaged container ${id}`);
    }
    await json(
      "DELETE",
      `/containers/${encodeURIComponent(info.Id)}?force=true&v=true`,
      undefined,
      true,
    );
    return info.Config.Labels ?? {};
  };

  const ensureImage = async (image: string) => {
    if (await inspectImage(image)) {
      return;
    }
    const res = await call("POST", `/images/create?fromImage=${encodeURIComponent(image)}`);
    if (res.status >= 400 || !(await inspectImage(image))) {
      throw new Error(`pull ${image} failed: ${res.status} ${res.body.toString("utf8")}`);
    }
  };

  const run = async (spec: BoxSpec, image: string): Promise<BoxRef> => {
    const created = await json<{
      Id: string;
    }>("POST", "/containers/create", {
      Image: image,
      // The image's own command runs; an open stdin keeps shell-only images (e.g. alpine) alive.
      OpenStdin: true,
      Env: Object.entries(spec.env ?? {}).map(([name, value]) => `${name}=${value}`),
      HostConfig:
        network === "host"
          ? {
              NetworkMode: network,
            }
          : {
              ...(network
                ? {
                    NetworkMode: network,
                  }
                : {}),
              ExtraHosts: [
                "host.docker.internal:host-gateway",
              ],
            },
      Labels: {
        [MANAGED]: "true",
        "workspaces.namespace": spec.namespace,
        "workspaces.key": spec.key,
      },
    });
    if (!created) {
      throw new Error("container create returned no id");
    }
    try {
      await json("POST", `/containers/${created.Id}/start`);
    } catch (e) {
      await removeContainer(created.Id);
      throw e;
    }
    return created.Id;
  };

  return {
    async create(spec) {
      await ensureImage(spec.image);
      return run(spec, spec.image);
    },

    async exec(ref, argv): Promise<ExecResult> {
      const exec = await json<{
        Id: string;
      }>("POST", `/containers/${encodeURIComponent(ref)}/exec`, {
        AttachStdout: true,
        AttachStderr: true,
        Cmd: argv,
      });
      if (!exec) {
        throw new Error("exec create returned no id");
      }
      const res = await call("POST", `/exec/${exec.Id}/start`, {
        Detach: false,
        Tty: false,
      });
      if (res.status >= 400) {
        throw new Error(`exec start: ${res.status} ${res.body.toString("utf8")}`);
      }
      const info = await json<{
        ExitCode: number;
      }>("GET", `/exec/${exec.Id}/json`);
      return {
        exitCode: info?.ExitCode ?? -1,
        ...demux(res.body),
      };
    },

    async destroy(ref) {
      await removeContainer(ref);
    },
  };
};
