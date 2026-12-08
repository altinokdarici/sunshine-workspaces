import { createHash, randomBytes } from "node:crypto";
import {
  DefaultAzureCredential,
  ManagedIdentityCredential,
  type TokenCredential,
} from "@azure/identity";
import type { BoxRef, BoxRuntime, BoxSpec } from "@workspaces/box";
import { z } from "zod";

const SIZES = {
  "0.5": "1Gi",
  "1": "2Gi",
  "2": "4Gi",
} as const;

/** Config settings for an Azure Container Apps sandbox box. */
export const AcaBoxSettings = z
  .strictObject({
    type: z.literal("aca-sandbox"),
    /** Disk image id in the sandbox group, or the `registry/repo@sha256:…` it was imported from. */
    image: z.string().min(1),
    subscription: z.string().min(1),
    resourceGroup: z.string().min(1),
    /** Azure region of the sandbox group, e.g. "westus2". */
    region: z.string().regex(/^[a-z0-9]+$/),
    sandboxGroup: z.string().min(1),
    cpu: z
      .enum([
        "0.5",
        "1",
        "2",
      ])
      .default("1"),
    memory: z
      .enum([
        "1Gi",
        "2Gi",
        "4Gi",
      ])
      .default("2Gi"),
    /** Managed identity client id; without it `DefaultAzureCredential` is used (e.g. `az login`). */
    clientId: z.string().min(1).optional(),
    /** The box's main process, run after its env file is sourced. Defaults to the default image's CMD. */
    command: z.array(z.string().min(1)).min(1).default([
      "node",
      "/opt/workspaces/agent-host.mjs",
    ]),
    /** Backstop: the platform deletes a sandbox this long after create, in seconds (default 30 days). */
    autoDeleteSeconds: z
      .number()
      .int()
      .positive()
      .default(30 * 24 * 3600),
  })
  .refine((s) => SIZES[s.cpu] === s.memory, {
    message: "cpu/memory must be one of 0.5/1Gi, 1/2Gi or 2/4Gi",
    path: [
      "memory",
    ],
  });
export type AcaBoxSettings = z.infer<typeof AcaBoxSettings>;

/**
 * Boxes pull work from the service, so their `WORKSPACES_URL` must be HTTPS
 * (loopback is allowed for local tests). Returns an error message, if any.
 */
export const checkServiceUrl = (url: string): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `'${url}' is not a URL`;
  }
  const loopback = [
    "localhost",
    "127.0.0.1",
    "[::1]",
  ].includes(parsed.hostname);
  return parsed.protocol === "https:" || loopback
    ? undefined
    : `aca-sandbox boxes need an https service URL, got '${url}'`;
};

/** A long-running operation; the SDK's `PollerLike` satisfies it. */
export type Poller<T> = {
  pollUntilDone(options?: { abortSignal?: AbortSignal }): Promise<T>;
};
type LroOptions = {
  updateIntervalInMs?: number;
};

export type AcaSandbox = {
  id: string;
  labels: Record<string, string>;
};
export type AcaSnapshot = {
  id: string;
  labels: Record<string, string>;
  sandboxId?: string;
};

/** The subset of the SDK's `SandboxGroupClient` this runtime uses. */
export type AcaClient = {
  sandboxes: {
    beginCreate(
      body: {
        sourcesRef: {
          diskImage?: {
            id: string;
          };
          snapshot?: {
            id: string;
          };
        };
        resources?: {
          cpu: string;
          memory: string;
          disk: string;
        };
        lifecycle?: {
          autoDelete?: {
            enabled: boolean;
            deleteIntervalSeconds?: number;
          };
        };
        labels?: Record<string, string>;
        entrypoint?: string[];
        cmd?: string[];
      },
      options?: LroOptions,
    ): Poller<AcaSandbox>;
    beginDelete(id: string, options?: LroOptions): Poller<void>;
    list(options?: { labels?: Record<string, string> }): AsyncIterable<AcaSandbox>;
    beginCreateSnapshot(
      id: string,
      options?: LroOptions & {
        name?: string;
      },
    ): Poller<AcaSnapshot>;
  };
  snapshots: {
    get(id: string): Promise<AcaSnapshot>;
    list(): AsyncIterable<AcaSnapshot>;
    beginDelete(id: string, options?: LroOptions): Poller<void>;
  };
  diskImages: {
    list(): AsyncIterable<{
      id: string;
      image?: {
        base: string;
      };
      status?: {
        state: string;
      };
    }>;
  };
  files: {
    write(
      id: string,
      path: string,
      content: string,
      options?: {
        mode?: string;
        createDirs?: boolean;
      },
    ): Promise<void>;
  };
};

export type AcaClientFactory = (settings: AcaBoxSettings, credential: TokenCredential) => AcaClient;

export type AcaRuntimeOptions = {
  settings: AcaBoxSettings;
  /** Defaults to the real `SandboxGroupClient`; tests inject a fake. */
  clientFactory?: AcaClientFactory;
  credential?: TokenCredential;
  /** Per long-running operation (default 120 s). */
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
};

const PROJECT = "workspaces";
const BOX_LABEL = "workspaces-box";
const DISK = "10Gi";
/** Written via the files API (as root, mode 600) and sourced by the entrypoint before the main process starts. */
export const ENV_FILE = "/etc/workspaces/box.env";

const ENTRYPOINT = [
  "/bin/sh",
  "-c",
  `while [ ! -f ${ENV_FILE} ]; do sleep 0.2; done; chmod 600 ${ENV_FILE}; set -a; . ${ENV_FILE}; set +a; exec "$@"`,
  "box",
];

/** `<ns>-<key>` made label- and name-safe, plus a hash so sanitized names can't collide. */
export const boxIdOf = (namespace: string, key: string) => {
  const readable = `${namespace}-${key}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const hash = createHash("sha256").update(`${namespace}/${key}`).digest("hex").slice(0, 8);
  return `${readable || "box"}-${hash}`;
};

/** `<box>-<base36 time><4 hex>`, at most 63 characters. */
export const snapshotName = (boxId: string, now: number) =>
  `${boxId}-${now.toString(36)}${randomBytes(2).toString("hex")}`.slice(0, 63);

type Ref = {
  kind: "sandbox" | "snapshot";
  box: string;
  id: string;
};
const formatRef = ({ kind, box, id }: Ref): BoxRef => `${kind}/${box}/${id}`;
const parseRef = (ref: BoxRef): Ref => {
  const [kind, box, ...id] = ref.split("/");
  if ((kind !== "sandbox" && kind !== "snapshot") || !box || !id.length) {
    throw new Error(`not an aca-sandbox ref: ${ref}`);
  }
  return {
    kind,
    box,
    id: id.join("/"),
  };
};

const isNotFound = (e: unknown) =>
  (
    e as {
      statusCode?: number;
    } | null
  )?.statusCode === 404;

const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

const loadSdkFactory = async (): Promise<AcaClientFactory> => {
  const { SandboxGroupClient, endpointForRegion } = await import("@azure/containerapps-sandbox");
  return (settings, credential) =>
    new SandboxGroupClient(
      credential,
      endpointForRegion(settings.region),
      settings.subscription,
      settings.resourceGroup,
      settings.sandboxGroup,
    );
};

export const createAcaRuntime = ({
  settings,
  clientFactory,
  credential,
  timeoutMs = 120_000,
  pollIntervalMs = 250,
  now = Date.now,
}: AcaRuntimeOptions): BoxRuntime => {
  let client: Promise<AcaClient> | undefined;
  const getClient = () => {
    client ??= (async () => {
      const cred =
        credential ??
        (settings.clientId
          ? new ManagedIdentityCredential({
              clientId: settings.clientId,
            })
          : new DefaultAzureCredential());
      return (clientFactory ?? (await loadSdkFactory()))(settings, cred);
    })();
    return client;
  };

  const lro = {
    updateIntervalInMs: pollIntervalMs,
  };
  const wait = <T>(poller: Poller<T>) =>
    poller.pollUntilDone({
      abortSignal: AbortSignal.timeout(timeoutMs),
    });

  let diskImageId: Promise<string> | undefined;
  const resolveDiskImage = () => {
    diskImageId ??= (async () => {
      if (!settings.image.includes("@sha256:")) {
        return settings.image;
      }
      for await (const image of (await getClient()).diskImages.list()) {
        if (image.image?.base === settings.image && image.status?.state === "Ready") {
          return image.id;
        }
      }
      throw new Error(`no Ready disk image for ${settings.image} in ${settings.sandboxGroup}`);
    })().catch((e) => {
      diskImageId = undefined;
      throw e;
    });
    return diskImageId;
  };

  const labelsOf = (box: string) => ({
    project: PROJECT,
    [BOX_LABEL]: box,
  });

  const owned = (labels: Record<string, string>, box: string) =>
    labels.project === PROJECT && labels[BOX_LABEL] === box;

  /** Every sandbox of one box; throws if one carries foreign labels. */
  const sandboxesOf = async (box: string) => {
    const found: AcaSandbox[] = [];
    for await (const s of (await getClient()).sandboxes.list({
      labels: {
        [BOX_LABEL]: box,
      },
    })) {
      if (!owned(s.labels, box)) {
        throw new Error(`refusing to touch sandbox ${s.id}: labels are not ours`);
      }
      found.push(s);
    }
    return found;
  };

  const deleteSandbox = async (id: string) => {
    try {
      await wait((await getClient()).sandboxes.beginDelete(id, lro));
    } catch (e) {
      if (!isNotFound(e)) {
        throw e;
      }
    }
  };

  const deleteSnapshot = async (id: string) => {
    try {
      await wait((await getClient()).snapshots.beginDelete(id, lro));
    } catch (e) {
      if (!isNotFound(e)) {
        throw e;
      }
    }
  };

  const snapshotBelongs = (s: AcaSnapshot, box: string) =>
    (s.labels.name ?? s.id).startsWith(`${box}-`);

  /** The box has no swap, so let tools reserve more virtual memory than exists. */
  const tune = async (id: string) =>
    (await getClient()).files.write(id, "/proc/sys/vm/overcommit_memory", "1", {
      createDirs: false,
    });

  const start = async (
    box: string,
    sourcesRef: {
      diskImage?: {
        id: string;
      };
      snapshot?: {
        id: string;
      };
    },
  ) => {
    const c = await getClient();
    const sandbox = await wait(
      c.sandboxes.beginCreate(
        {
          sourcesRef,
          ...(sourcesRef.diskImage
            ? {
                resources: {
                  cpu: settings.cpu,
                  memory: settings.memory,
                  disk: DISK,
                },
                entrypoint: ENTRYPOINT,
                cmd: settings.command,
              }
            : {}),
          lifecycle: {
            autoDelete: {
              enabled: true,
              deleteIntervalSeconds: settings.autoDeleteSeconds,
            },
          },
          labels: labelsOf(box),
        },
        lro,
      ),
    );
    try {
      await tune(sandbox.id);
    } catch (e) {
      await deleteSandbox(sandbox.id);
      throw e;
    }
    return sandbox;
  };

  return {
    capabilities: {
      snapshot: "memory",
    },

    async create(spec: BoxSpec) {
      const env = spec.env ?? {};
      const urlError = env.WORKSPACES_URL ? checkServiceUrl(env.WORKSPACES_URL) : undefined;
      if (urlError) {
        throw new Error(urlError);
      }
      const box = boxIdOf(spec.namespace, spec.key);
      const sandbox = await start(box, {
        diskImage: {
          id: await resolveDiskImage(),
        },
      });
      try {
        // Secrets go in a root-only file, never in the sandbox's readable `environment` or labels.
        const lines = Object.entries(env).map(([name, value]) => `${name}=${shellQuote(value)}\n`);
        await (await getClient()).files.write(sandbox.id, ENV_FILE, lines.join(""), {
          mode: "0600",
          createDirs: true,
        });
      } catch (e) {
        await deleteSandbox(sandbox.id);
        throw e;
      }
      return formatRef({
        kind: "sandbox",
        box,
        id: sandbox.id,
      });
    },

    async hibernate(ref) {
      const r = parseRef(ref);
      if (r.kind === "snapshot") {
        return ref;
      }
      const snapshot = await wait(
        (await getClient()).sandboxes.beginCreateSnapshot(r.id, {
          ...lro,
          name: snapshotName(r.box, now()),
        }),
      );
      await deleteSandbox(r.id);
      return formatRef({
        kind: "snapshot",
        box: r.box,
        id: snapshot.id,
      });
    },

    async resume(ref) {
      const r = parseRef(ref);
      if (r.kind === "sandbox") {
        return ref;
      }
      const snapshot = await (await getClient()).snapshots.get(r.id);
      if (!snapshotBelongs(snapshot, r.box)) {
        throw new Error(`snapshot ${r.id} does not belong to box ${r.box}`);
      }
      // A retried resume may have left a sandbox behind; a hibernated box has none.
      for (const stray of await sandboxesOf(r.box)) {
        await deleteSandbox(stray.id);
      }
      const sandbox = await start(r.box, {
        snapshot: {
          id: r.id,
        },
      });
      // The snapshot is spent once its sandbox runs; the next hibernate makes a new one.
      await deleteSnapshot(r.id);
      return formatRef({
        kind: "sandbox",
        box: r.box,
        id: sandbox.id,
      });
    },

    async destroy(ref) {
      const r = parseRef(ref);
      for (const s of await sandboxesOf(r.box)) {
        await deleteSandbox(s.id);
      }
      for await (const s of (await getClient()).snapshots.list()) {
        if (snapshotBelongs(s, r.box)) {
          await deleteSnapshot(s.id);
        }
      }
    },
  };
};
