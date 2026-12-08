import { type BoxRuntime, createFakeRuntime } from "@workspaces/box";
import { describe, expect, it } from "vitest";
import { createCore, type NamespaceDef } from "./index.js";

const ctx = {
  requestId: "test",
};

const setup = async (
  idleTimeout?: string | null,
  snapshot: BoxRuntime["capabilities"]["snapshot"] = "disk",
) => {
  let t = Date.parse("2026-01-01T00:00:00Z");
  const fake = createFakeRuntime();
  // One-shot gates that hold the next hibernate, or fail the next resume.
  let gate: Promise<void> | undefined;
  let failResume = false;
  const runtime: BoxRuntime = {
    ...fake,
    capabilities: {
      snapshot,
    },
    hibernate: async (ref) => {
      const g = gate;
      gate = undefined;
      await g;
      return fake.hibernate(ref);
    },
    resume: async (ref) => {
      if (failResume) {
        failResume = false;
        throw new Error("boom");
      }
      return fake.resume(ref);
    },
  };
  const namespaces: NamespaceDef[] = [
    {
      name: "n",
      labels: {},
      defaultTtl: "P14D",
      ...(idleTimeout === undefined
        ? {}
        : {
            idleTimeout,
          }),
      box: {
        type: "fake",
        image: "img:1",
      },
    },
  ];
  const core = createCore({
    now: () => new Date(t),
    namespaces,
    runtimeFor: () => runtime,
  });
  await core.workspaces.create(ctx, "n", "w", {});
  const state = async () => {
    const w = await core.workspaces.get(ctx, "n", "w");
    return w.ok ? w.value.state : undefined;
  };
  return {
    core,
    fake,
    state,
    advance: (ms: number) => {
      t += ms;
    },
    failNextResume: () => {
      failResume = true;
    },
    hold: () => {
      let release = () => {};
      gate = new Promise((r) => {
        release = r;
      });
      return release;
    },
  };
};

describe("lifecycle", () => {
  it("hibernates to a snapshot and resumes to a new box", async () => {
    const { core, fake, state } = await setup();
    expect(fake.boxes.size).toBe(1);
    expect(await core.lifecycle.hibernate(ctx, "n", "w")).toMatchObject({
      ok: true,
      value: {
        state: "hibernating",
      },
    });
    await core.lifecycle.settle();
    expect(await state()).toBe("hibernated");
    expect(fake.boxes.size).toBe(0);
    expect(fake.snapshots.size).toBe(1);

    expect(await core.lifecycle.resume(ctx, "n", "w")).toMatchObject({
      ok: true,
      value: {
        state: "resuming",
      },
    });
    await core.lifecycle.settle();
    expect(await state()).toBe("ready");
    expect(fake.boxes.size).toBe(1);
    const metrics = await core.metrics.get(ctx, "n", "w");
    expect(
      metrics.ok &&
        metrics.value.lifecycle.events.map((e) => [
          e.kind,
          e.trigger,
          e.ok,
        ]),
    ).toEqual([
      [
        "create",
        "api",
        true,
      ],
      [
        "hibernate",
        "api",
        true,
      ],
      [
        "resume",
        "api",
        true,
      ],
    ]);

    await core.workspaces.delete(ctx, "n", "w");
    await core.lifecycle.settle();
    expect(fake.snapshots.size).toBe(0);
  });

  it("refuses to hibernate with a queued message; resuming a ready workspace is a no-op", async () => {
    const { core } = await setup();
    expect(await core.lifecycle.resume(ctx, "n", "w")).toMatchObject({
      ok: true,
      value: {
        state: "ready",
      },
    });
    await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    expect(await core.lifecycle.hibernate(ctx, "n", "w")).toMatchObject({
      ok: false,
      error: {
        kind: "Conflict",
      },
    });
  });

  it("wakes a hibernated workspace when a message arrives", async () => {
    const { core, state } = await setup();
    await core.lifecycle.hibernate(ctx, "n", "w");
    await core.lifecycle.settle();
    const sent = await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    expect(sent).toMatchObject({
      ok: true,
      value: {
        status: "queued",
      },
    });
    await core.lifecycle.settle();
    expect(await state()).toBe("ready");
  });

  it("resumes after hibernating when a message arrived mid-hibernate", async () => {
    const { core, state, hold } = await setup();
    const release = hold();
    await core.lifecycle.hibernate(ctx, "n", "w");
    expect(await state()).toBe("hibernating");
    await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    release();
    await core.lifecycle.settle();
    expect(await state()).toBe("ready");
    const list = await core.messages.list(ctx, "n", "w");
    expect(list.ok && list.value.items[0]?.status).toBe("queued");
  });

  it("hibernates idle workspaces after the namespace idleTimeout", async () => {
    const { core, state, advance } = await setup("PT10M");
    advance(9 * 60_000);
    expect((await core.reaper.sweep(ctx)).ok).toBe(true);
    expect(await state()).toBe("ready");
    advance(2 * 60_000);
    expect(await core.reaper.sweep(ctx)).toMatchObject({
      ok: true,
      value: {
        hibernated: 1,
      },
    });
    expect(await state()).toBe("hibernated");
  });

  it("does not hibernate busy workspaces or when idleTimeout is disabled", async () => {
    const busy = await setup();
    await busy.core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    busy.advance(60 * 60_000);
    await busy.core.reaper.sweep(ctx);
    expect(await busy.state()).toBe("ready");

    const never = await setup(null);
    never.advance(24 * 60 * 60_000);
    await never.core.reaper.sweep(ctx);
    expect(await never.state()).toBe("ready");
  });

  it("never hibernates a box that can't snapshot", async () => {
    const { core, state, advance } = await setup("PT10M", "none");
    expect(await core.lifecycle.hibernate(ctx, "n", "w")).toMatchObject({
      ok: false,
      error: {
        kind: "Conflict",
      },
    });
    advance(60 * 60_000);
    await core.reaper.sweep(ctx);
    expect(await state()).toBe("ready");
  });

  it("resumes hibernated workspaces with queued messages on the next sweep", async () => {
    const { core, state, failNextResume } = await setup();
    await core.lifecycle.hibernate(ctx, "n", "w");
    await core.lifecycle.settle();
    failNextResume();
    await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    await core.lifecycle.settle();
    expect(await state()).toBe("hibernated");
    expect(await core.reaper.sweep(ctx)).toMatchObject({
      value: {
        resumed: 1,
      },
    });
    expect(await state()).toBe("ready");
  });

  it("retries a transition stuck for more than five minutes", async () => {
    const { core, state, advance, hold } = await setup();
    const release = hold();
    await core.lifecycle.hibernate(ctx, "n", "w");
    advance(4 * 60_000);
    expect(await core.reaper.sweep(ctx)).toMatchObject({
      value: {
        retried: 0,
      },
    });
    advance(2 * 60_000);
    expect(await core.reaper.sweep(ctx)).toMatchObject({
      value: {
        retried: 1,
      },
    });
    expect(await state()).toBe("hibernated");
    release();
    await core.lifecycle.settle();
    expect(await state()).toBe("hibernated");
  });
});
