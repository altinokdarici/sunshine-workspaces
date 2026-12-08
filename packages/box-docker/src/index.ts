import { request } from "node:http";
import type { BoxRef, BoxRuntime, ExecResult } from "@workspaces/box";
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
const SNAPSHOT = "workspaces.snapshot";
/** Repository the snapshot images live in, for all generations of one box. */
const SNAPSHOT_REPO = "workspaces.snapshot.repo";
const SNAPSHOT_SEQ = "workspaces.snapshot.seq";
/** On a resumed container: the snapshot image it runs from. */
const SNAPSHOT_IMAGE = "workspaces.snapshot.image";
const SNAPSHOT_PREFIX = "workspaces-snapshot/";

const isSnapshotRef = (ref: BoxRef) => ref.startsWith(SNAPSHOT_PREFIX);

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

  type Inspected = {
    Id: string;
    Name?: string;
    Config: {
      Labels: Labels;
      Env?: string[] | null;
    };
  };
  const inspectContainer = (id: string) =>
    json<Inspected>("GET", `/containers/${encodeURIComponent(id)}/json`, undefined, true);
  const inspectImage = (name: string) =>
    json<Inspected>("GET", `/images/${encodeURIComponent(name)}/json`, undefined, true);

  /** Removes a managed image by name or id; resolves if it is already gone. */
  const removeImage = async (name: string) => {
    const info = await inspectImage(name);
    if (!info) {
      return;
    }
    if (!isManaged(info.Config.Labels)) {
      throw new Error(`refusing to remove unmanaged image ${name}`);
    }
    await json("DELETE", `/images/${encodeURIComponent(name)}?force=true`, undefined, true);
  };

  /** Removes every snapshot image of one workspace, newest (children) first. */
  const removeSnapshots = async (labels: Labels) => {
    const namespace = labels?.["workspaces.namespace"];
    const key = labels?.["workspaces.key"];
    if (namespace === undefined || key === undefined) {
      return;
    }
    const filters = JSON.stringify({
      label: [
        `${MANAGED}=true`,
        `${SNAPSHOT}=true`,
        `workspaces.namespace=${namespace}`,
        `workspaces.key=${key}`,
      ],
    });
    const images =
      (await json<
        {
          Id: string;
          Created: number;
        }[]
      >("GET", `/images/json?filters=${encodeURIComponent(filters)}`)) ?? [];
    for (const image of images.sort((a, b) => b.Created - a.Created)) {
      await removeImage(image.Id);
    }
  };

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

  const run = async (
    image: string,
    env: string[],
    labels: Record<string, string>,
  ): Promise<BoxRef> => {
    const created = await json<{
      Id: string;
    }>("POST", "/containers/create", {
      Image: image,
      // The image's own command runs; an open stdin keeps shell-only images (e.g. alpine) alive.
      OpenStdin: true,
      Env: env,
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
        ...labels,
        [MANAGED]: "true",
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
      return run(
        spec.image,
        Object.entries(spec.env ?? {}).map(([name, value]) => `${name}=${value}`),
        {
          "workspaces.namespace": spec.namespace,
          "workspaces.key": spec.key,
        },
      );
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
      if (isSnapshotRef(ref)) {
        const info = await inspectImage(ref);
        if (info) {
          await removeSnapshots(info.Config.Labels);
        }
        return;
      }
      const labels = await removeContainer(ref);
      if (labels) {
        await removeSnapshots(labels);
      }
    },

    async hibernate(ref) {
      const info = await inspectContainer(ref);
      if (!info) {
        throw new Error(`no container ${ref}`);
      }
      const labels = info.Config.Labels ?? {};
      if (!isManaged(labels)) {
        throw new Error(`refusing to hibernate unmanaged container ${ref}`);
      }
      const name = (info.Name ?? info.Id).replace(/^\//, "").toLowerCase();
      const repo = labels[SNAPSHOT_REPO] ?? `${SNAPSHOT_PREFIX}${name}`;
      const seq = Number(labels[SNAPSHOT_SEQ] ?? 0) + 1;
      // Stop first so the agent host and its agent flush and exit cleanly.
      await json("POST", `/containers/${encodeURIComponent(info.Id)}/stop?t=10`, undefined, true);
      const { [SNAPSHOT_IMAGE]: previous, ...kept } = labels;
      await json(
        "POST",
        `/commit?container=${encodeURIComponent(info.Id)}&repo=${encodeURIComponent(repo)}&tag=${seq}`,
        {
          Labels: {
            ...kept,
            [MANAGED]: "true",
            [SNAPSHOT]: "true",
            [SNAPSHOT_REPO]: repo,
            [SNAPSHOT_SEQ]: String(seq),
          },
        },
      );
      const snapshot = `${repo}:${seq}`;
      if (!(await inspectImage(snapshot))) {
        throw new Error(`commit of ${ref} produced no image`);
      }
      await removeContainer(info.Id);
      if (previous && previous !== snapshot) {
        await removeImage(previous);
      }
      return snapshot;
    },

    async resume(ref) {
      const info = await inspectImage(ref);
      const labels = info?.Config.Labels ?? {};
      if (!info || !isManaged(labels) || labels[SNAPSHOT] !== "true") {
        throw new Error(`no snapshot image ${ref}`);
      }
      return run(ref, info.Config.Env ?? [], {
        ...labels,
        [SNAPSHOT]: "false",
        [SNAPSHOT_IMAGE]: ref,
      });
    },
  };
};
