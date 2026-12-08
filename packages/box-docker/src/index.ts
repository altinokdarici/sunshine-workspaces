import { request } from "node:http";
import type { BoxRef, BoxRuntime } from "@workspaces/box";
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
    };
  };
  const inspectContainer = (id: string) =>
    json<Inspected>("GET", `/containers/${encodeURIComponent(id)}/json`, undefined, true);
  const inspectImage = (name: string) =>
    json<Inspected>("GET", `/images/${encodeURIComponent(name)}/json`, undefined, true);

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
    capabilities: {
      snapshot: "disk",
    },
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

    async destroy(ref) {
      await removeContainer(ref);
    },

    async hibernate(ref) {
      const info = await inspectContainer(ref);
      if (!info) {
        throw new Error(`no container ${ref}`);
      }
      if (!isManaged(info.Config.Labels)) {
        throw new Error(`refusing to hibernate unmanaged container ${ref}`);
      }
      // Stopping lets the agent host and its agent flush and exit; the container and its filesystem stay.
      await json("POST", `/containers/${encodeURIComponent(info.Id)}/stop?t=10`);
      return info.Id;
    },

    async resume(ref) {
      const info = await inspectContainer(ref);
      if (!info || !isManaged(info.Config.Labels)) {
        throw new Error(`no container ${ref}`);
      }
      // Reruns the image's command, i.e. the agent host. 304 (already running) is fine.
      await json("POST", `/containers/${encodeURIComponent(info.Id)}/start`);
      return info.Id;
    },
  };
};
