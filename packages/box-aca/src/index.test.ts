import { describe, expect, it } from "vitest";
import {
  AcaBoxSettings,
  type AcaClient,
  type AcaSandbox,
  type AcaSnapshot,
  boxIdOf,
  checkServiceUrl,
  createAcaRuntime,
  ENV_FILE,
  snapshotName,
} from "./index.js";

const settings = AcaBoxSettings.parse({
  type: "aca-sandbox",
  image: "myacr.azurecr.io/box@sha256:abc",
  subscription: "sub",
  resourceGroup: "rg",
  region: "westus2",
  sandboxGroup: "grp",
});

const notFound = () =>
  Object.assign(new Error("not found"), {
    statusCode: 404,
  });

const done = <T>(value: () => T) => ({
  pollUntilDone: async () => value(),
});

const createFakeClient = () => {
  const sandboxes = new Map<
    string,
    AcaSandbox & {
      source: unknown;
      files: Map<string, string>;
      body: unknown;
    }
  >();
  const snapshots = new Map<string, AcaSnapshot>();
  let seq = 0;
  const client: AcaClient = {
    sandboxes: {
      beginCreate: (body) =>
        done(() => {
          if (body.sourcesRef.snapshot && !snapshots.has(body.sourcesRef.snapshot.id)) {
            throw notFound();
          }
          const id = `sbx-${++seq}`;
          const s = {
            id,
            labels: body.labels ?? {},
            source: body.sourcesRef,
            files: new Map<string, string>(),
            body,
          };
          sandboxes.set(id, s);
          return s;
        }),
      beginDelete: (id) =>
        done(() => {
          if (!sandboxes.delete(id)) {
            throw notFound();
          }
        }),
      list: async function* (options) {
        for (const s of sandboxes.values()) {
          if (Object.entries(options?.labels ?? {}).every(([k, v]) => s.labels[k] === v)) {
            yield s;
          }
        }
      },
      beginCreateSnapshot: (id, options) =>
        done(() => {
          if (!sandboxes.has(id)) {
            throw notFound();
          }
          const snap = {
            id: `snap-${++seq}`,
            labels: {
              name: options?.name ?? "",
            },
            sandboxId: id,
          };
          snapshots.set(snap.id, snap);
          return snap;
        }),
    },
    snapshots: {
      get: async (id) => {
        const s = snapshots.get(id);
        if (!s) {
          throw notFound();
        }
        return s;
      },
      list: async function* () {
        yield* snapshots.values();
      },
      beginDelete: (id) =>
        done(() => {
          if (!snapshots.delete(id)) {
            throw notFound();
          }
        }),
    },
    diskImages: {
      list: async function* () {
        yield {
          id: "img-old",
          image: {
            base: settings.image,
          },
          status: {
            state: "Failed",
          },
        };
        yield {
          id: "img-1",
          image: {
            base: settings.image,
          },
          status: {
            state: "Ready",
          },
        };
      },
    },
    files: {
      write: async (id, path, content) => {
        const s = sandboxes.get(id);
        if (!s) {
          throw notFound();
        }
        s.files.set(path, content);
      },
    },
  };
  return {
    client,
    sandboxes,
    snapshots,
  };
};

const setup = () => {
  const fake = createFakeClient();
  const rt = createAcaRuntime({
    settings,
    clientFactory: () => fake.client,
    credential: {
      getToken: async () => null,
    },
  });
  return {
    ...fake,
    rt,
  };
};

const spec = {
  namespace: "ns",
  key: "Key_1",
  image: "ignored",
  env: {
    WORKSPACES_URL: "https://ws.example.com",
    WORKSPACES_TOKEN: "s3cr'et",
  },
};

describe("AcaBoxSettings", () => {
  it("accepts only the supported sizes", () => {
    expect(settings).toMatchObject({
      cpu: "1",
      memory: "2Gi",
    });
    for (const [cpu, memory, ok] of [
      [
        "0.5",
        "1Gi",
        true,
      ],
      [
        "2",
        "4Gi",
        true,
      ],
      [
        "2",
        "2Gi",
        false,
      ],
      [
        "4",
        "8Gi",
        false,
      ],
    ] as const) {
      expect(
        AcaBoxSettings.safeParse({
          ...settings,
          cpu,
          memory,
        }).success,
      ).toBe(ok);
    }
  });
});

describe("checkServiceUrl", () => {
  it("requires https except on loopback", () => {
    expect(checkServiceUrl("https://ws.example.com")).toBeUndefined();
    expect(checkServiceUrl("http://127.0.0.1:8080")).toBeUndefined();
    expect(checkServiceUrl("http://ws.example.com")).toMatch(/https/);
  });
});

describe("names", () => {
  it("makes safe box ids and snapshot names of at most 63 characters", () => {
    const box = boxIdOf("team-a", "a".repeat(100));
    expect(box).toMatch(/^[a-z0-9-]+-[0-9a-f]{8}$/);
    expect(boxIdOf("a", "b_c")).not.toBe(boxIdOf("a", "b-c"));
    const name = snapshotName(box, Date.parse("2026-12-08T00:00:00Z"));
    expect(name.length).toBeLessThanOrEqual(63);
    expect(name).toMatch(new RegExp(`^${box}-[0-9a-z]+[0-9a-f]{4}$`));
  });
});

describe("aca-sandbox runtime", () => {
  it("creates from the Ready disk image with labels, size, env file and overcommit", async () => {
    const { rt, sandboxes } = setup();
    const ref = await rt.create(spec);
    const [s] = [
      ...sandboxes.values(),
    ];
    expect(ref).toBe(`sandbox/${boxIdOf("ns", "Key_1")}/${s?.id}`);
    expect(s?.body).toMatchObject({
      sourcesRef: {
        diskImage: {
          id: "img-1",
        },
      },
      resources: {
        cpu: "1",
        memory: "2Gi",
        disk: "10Gi",
      },
      lifecycle: {
        autoDelete: {
          enabled: true,
        },
      },
      labels: {
        project: "workspaces",
        "workspaces-box": boxIdOf("ns", "Key_1"),
      },
      cmd: [
        "node",
        "/opt/workspaces/agent-host.mjs",
      ],
    });
    expect(JSON.stringify(s?.body)).not.toContain("s3cr");
    expect(s?.files.get("/proc/sys/vm/overcommit_memory")).toBe("1");
    expect(s?.files.get(ENV_FILE)).toBe(
      `WORKSPACES_URL='https://ws.example.com'\nWORKSPACES_TOKEN='s3cr'"'"'et'\n`,
    );
  });

  it("refuses a non-https service URL", async () => {
    const { rt, sandboxes } = setup();
    await expect(
      rt.create({
        ...spec,
        env: {
          WORKSPACES_URL: "http://ws.example.com",
        },
      }),
    ).rejects.toThrow(/https/);
    expect(sandboxes.size).toBe(0);
  });

  it("hibernates to a snapshot, resumes from it and spends the snapshot", async () => {
    const { rt, sandboxes, snapshots } = setup();
    const ref = await rt.create(spec);
    const snap = await rt.hibernate(ref);
    expect(snap).toMatch(/^snapshot\//);
    expect(sandboxes.size).toBe(0);
    expect(snapshots.size).toBe(1);
    expect(await rt.hibernate(snap)).toBe(snap);

    const next = await rt.resume(snap);
    expect(next).toMatch(/^sandbox\//);
    expect(await rt.resume(next)).toBe(next);
    const [s] = [
      ...sandboxes.values(),
    ];
    expect(s?.body).toMatchObject({
      sourcesRef: {
        snapshot: {},
      },
    });
    expect(s?.files.get("/proc/sys/vm/overcommit_memory")).toBe("1");
    expect(snapshots.size).toBe(0);
  });

  it("refuses to resume another box's snapshot", async () => {
    const { rt } = setup();
    const mine = await rt.hibernate(await rt.create(spec));
    const theirs = await rt.hibernate(
      await rt.create({
        ...spec,
        key: "other",
      }),
    );
    const forged = mine.replace(/[^/]+$/, theirs.split("/").at(-1) ?? "");
    await expect(rt.resume(forged)).rejects.toThrow(/does not belong/);
  });

  it("destroys sandboxes and snapshots and is idempotent", async () => {
    const { rt, sandboxes, snapshots } = setup();
    const snap = await rt.hibernate(await rt.create(spec));
    const other = await rt.create({
      ...spec,
      key: "other",
    });
    const running = await rt.resume(snap);
    await rt.hibernate(running);
    const again = await rt.resume(
      [
        ...snapshots.keys(),
      ].map((id) => `snapshot/${boxIdOf("ns", "Key_1")}/${id}`)[0] ?? "",
    );
    await rt.destroy(again);
    await rt.destroy(again);
    await rt.destroy(snap);
    expect([
      ...sandboxes.keys(),
    ]).toEqual([
      other.split("/").at(-1),
    ]);
    expect(snapshots.size).toBe(0);
  });

  it("refuses to delete sandboxes with foreign labels", async () => {
    const { rt, sandboxes } = setup();
    const ref = await rt.create(spec);
    const s = [
      ...sandboxes.values(),
    ][0];
    if (s) {
      s.labels = {
        ...s.labels,
        project: "someone-else",
      };
    }
    await expect(rt.destroy(ref)).rejects.toThrow(/not ours/);
    expect(sandboxes.size).toBe(1);
  });
});
