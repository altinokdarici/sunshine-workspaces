import { type BoxRuntime, createFakeRuntime } from "@workspaces/box";
import type { LifecycleEvent } from "@workspaces/contract";
import { createMemoryStore } from "@workspaces/store";
import { describe, expect, it } from "vitest";
import { createCore, createStore, type NamespaceDef } from "./index.js";

const ctx = {
  requestId: "test",
};
const HOUR = 3_600_000;

const setup = () => {
  let t = Date.parse("2026-01-01T00:00:00Z");
  const fake = createFakeRuntime();
  const destroyed: string[] = [];
  let failDestroy = false;
  let gate: Promise<void> | undefined;
  const runtime: BoxRuntime = {
    ...fake,
    destroy: async (ref) => {
      await gate;
      if (failDestroy) {
        throw new Error("boom");
      }
      destroyed.push(ref);
      return fake.destroy(ref);
    },
  };
  const namespaces: NamespaceDef[] = [
    {
      name: "n",
      labels: {},
      defaultTtl: "PT1H",
      box: {
        type: "fake",
        image: "img:1",
      },
    },
  ];
  const events: LifecycleEvent[] = [];
  const backend = createMemoryStore();
  const store = createStore(backend);
  const core = createCore({
    now: () => new Date(t),
    namespaces,
    store,
    runtimeFor: () => runtime,
    observer: {
      lifecycleRecorded: ({ event }) => events.push(event),
    },
  });
  return {
    core,
    backend,
    store,
    destroyed,
    events,
    advance: (ms: number) => {
      t += ms;
    },
    failDestroy: (on: boolean) => {
      failDestroy = on;
    },
    hold: () => {
      let release = () => {};
      gate = new Promise((r) => {
        release = r;
      });
      return () => {
        gate = undefined;
        release();
      };
    },
  };
};

const sweep = async (core: ReturnType<typeof setup>["core"]) => {
  const result = await core.workspaces.sweepExpired(ctx);
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
};

describe("workspaces.sweepExpired", () => {
  it("deletes expired workspaces and keeps the rest", async () => {
    const { core, store, destroyed, events, advance } = setup();
    await core.workspaces.create(ctx, "n", "old", {});
    await core.workspaces.create(ctx, "n", "long", {
      ttl: "PT3H",
    });
    advance(HOUR);
    const report = await sweep(core);
    expect(report).toEqual({
      deleted: [
        {
          namespace: "n",
          key: "old",
          expiresAt: "2026-01-01T01:00:00.000Z",
        },
      ],
      skipped: 0,
      failed: 0,
    });
    expect(destroyed).toHaveLength(1);
    expect((await core.workspaces.get(ctx, "n", "old")).ok).toBe(false);
    expect((await core.workspaces.get(ctx, "n", "long")).ok).toBe(true);
    expect(await store.workspaces.count("n")).toBe(1);
    expect(events.at(-1)).toMatchObject({
      kind: "delete",
      trigger: "expiry",
      ok: true,
    });
  });

  it("extends expiry on activity", async () => {
    const { core, advance } = setup();
    await core.workspaces.create(ctx, "n", "w", {});
    advance(HOUR / 2);
    await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    const next = await core.messages.next(ctx, "n", "w", 0);
    const id = next.ok && next.value ? next.value.id : "";
    await core.messages.complete(ctx, "n", "w", id, {});
    advance(HOUR / 2);
    expect((await sweep(core)).deleted).toEqual([]);
    advance(HOUR / 2);
    expect((await sweep(core)).deleted).toHaveLength(1);
  });

  it("skips a workspace with a queued or running message", async () => {
    const { core, advance } = setup();
    await core.workspaces.create(ctx, "n", "w", {});
    await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    advance(2 * HOUR);
    expect(await sweep(core)).toMatchObject({
      deleted: [],
      skipped: 1,
    });
    await core.messages.next(ctx, "n", "w", 0);
    expect(await sweep(core)).toMatchObject({
      deleted: [],
      skipped: 1,
    });
    expect((await core.workspaces.get(ctx, "n", "w")).ok).toBe(true);
  });

  it("shares one pass between overlapping calls", async () => {
    const { core, destroyed, advance, hold } = setup();
    await core.workspaces.create(ctx, "n", "w", {});
    advance(HOUR);
    const release = hold();
    const first = core.workspaces.sweepExpired(ctx);
    const second = core.workspaces.sweepExpired(ctx);
    release();
    const [a, b] = await Promise.all([
      first,
      second,
    ]);
    expect(a).toBe(b);
    expect(destroyed).toHaveLength(1);
    expect((await sweep(core)).deleted).toEqual([]);
  });

  it("keeps the record when the box cannot be destroyed and retries next pass", async () => {
    const { core, advance, failDestroy, events } = setup();
    await core.workspaces.create(ctx, "n", "w", {});
    advance(HOUR);
    failDestroy(true);
    expect(await sweep(core)).toMatchObject({
      deleted: [],
      failed: 1,
    });
    const kept = await core.workspaces.get(ctx, "n", "w");
    expect(kept.ok && kept.value.state).toBe("ready");
    expect(events.at(-1)).toMatchObject({
      kind: "delete",
      ok: false,
    });
    failDestroy(false);
    expect((await sweep(core)).deleted).toHaveLength(1);
  });
});

describe("expiry index", () => {
  it("follows workspace writes", async () => {
    const { core, store, advance } = setup();
    await core.workspaces.create(ctx, "n", "w", {});
    expect(await store.workspaces.expired("n", "2026-01-01T01:00:00.000Z", 10)).toEqual([
      {
        key: "w",
        expiresAt: "2026-01-01T01:00:00.000Z",
      },
    ]);
    advance(HOUR / 2);
    await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    expect(await store.workspaces.expired("n", "2026-01-01T01:00:00.000Z", 10)).toEqual([]);
    expect(await store.workspaces.expired("n", "2026-01-01T02:00:00.000Z", 10)).toEqual([
      {
        key: "w",
        expiresAt: "2026-01-01T01:30:00.000Z",
      },
    ]);
    await core.workspaces.delete(ctx, "n", "w");
    expect(await store.workspaces.expired("n", "2027-01-01T00:00:00.000Z", 10)).toEqual([]);
    const list = await core.workspaces.list(ctx, "n", {
      limit: 10,
    });
    expect(list.ok && list.value.items).toEqual([]);
  });

  it("is backfilled for workspaces stored without it, once", async () => {
    const { core, store } = setup();
    await core.workspaces.create(ctx, "n", "w", {});
    const row = {
      key: "w",
      expiresAt: "2026-01-01T01:00:00.000Z",
    };
    // As if the record was written before the index existed.
    await store.workspaces.dropExpiry("n", row);
    expect(await store.workspaces.expired("n", "2027-01-01T00:00:00.000Z", 10)).toEqual([]);
    await store.workspaces.backfillExpiry("n");
    await store.workspaces.backfillExpiry("n");
    expect(await store.workspaces.expired("n", "2027-01-01T00:00:00.000Z", 10)).toEqual([
      row,
    ]);
  });

  it("drops stale rows during a sweep", async () => {
    const { core, backend, store, advance } = setup();
    await core.workspaces.create(ctx, "n", "w", {});
    await backend.batch([
      {
        type: "put",
        partition: "workspaces/n",
        key: "~exp/2026-01-01T00:30:00.000Z/w",
        value: {
          key: "w",
          expiresAt: "2026-01-01T00:30:00.000Z",
        },
      },
    ]);
    advance(HOUR * 0.75);
    expect(await sweep(core)).toEqual({
      deleted: [],
      skipped: 0,
      failed: 0,
    });
    expect((await core.workspaces.get(ctx, "n", "w")).ok).toBe(true);
    expect(await store.workspaces.expired("n", "2027-01-01T00:00:00.000Z", 10)).toEqual([
      {
        key: "w",
        expiresAt: "2026-01-01T01:00:00.000Z",
      },
    ]);
  });
});
