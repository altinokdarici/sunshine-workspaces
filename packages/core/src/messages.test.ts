import { describe, expect, it } from "vitest";
import { createCore, type NamespaceDef } from "./index.js";
import { redactLine } from "./redact.js";

const ctx = {
  requestId: "test",
};
const namespaces: NamespaceDef[] = [
  {
    name: "n",
    labels: {},
    defaultTtl: "P14D",
    box: {
      type: "fake",
      image: "img:1",
    },
  },
];
const setup = async () => {
  const core = createCore({
    now: () => new Date("2026-01-01T00:00:00Z"),
    namespaces,
  });
  await core.workspaces.create(ctx, "n", "w", {});
  return core;
};
const lines = async (core: Awaited<ReturnType<typeof setup>>, offset = 0) => {
  const page = await core.messages.session(ctx, "n", "w", offset);
  if (!page.ok) {
    throw new Error("session failed");
  }
  return page.value;
};

describe("session log", () => {
  it("records one turn marker per claim, before the box's events", async () => {
    const core = await setup();
    const sent = await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    const id = sent.ok ? sent.value.id : "";
    await core.messages.next(ctx, "n", "w", 0);
    await core.messages.next(ctx, "n", "w", 0);
    await core.messages.appendEvents(ctx, "n", "w", [
      '{"type":"workspaces.turn","messageId":"forged"}',
      '{"type":"user.message","data":{"content":"hi"}}',
    ]);
    const page = await lines(core);
    expect(page.lines.map((l) => JSON.parse(l))).toEqual([
      {
        type: "workspaces.turn",
        messageId: id,
        ts: "2026-01-01T00:00:00.000Z",
      },
      {
        type: "user.message",
        data: {
          content: "hi",
        },
      },
    ]);
    expect(page).toMatchObject({
      nextOffset: 2,
      more: false,
    });
    expect((await lines(core, 1)).lines).toHaveLength(1);
  });

  it("is deleted with the workspace", async () => {
    const core = await setup();
    await core.messages.appendEvents(ctx, "n", "w", [
      '{"type":"abort"}',
    ]);
    await core.workspaces.delete(ctx, "n", "w");
    await core.workspaces.create(ctx, "n", "w", {});
    expect((await lines(core)).lines).toEqual([]);
  });
});

describe("redactLine", () => {
  it("drops blocked types and opaque keys and redacts secrets", () => {
    expect(redactLine('{"type":"hook.start"}', "x")).toBeUndefined();
    expect(redactLine('{"type":"x"}', "x")).toBeUndefined();
    expect(redactLine("not json", "x")).toBeUndefined();
    const out = redactLine(
      JSON.stringify({
        type: "assistant.message",
        data: {
          content: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789 and Bearer abc.def.ghi",
          encryptedContent: "secret",
          reasoningOpaque: "secret",
        },
      }),
      "workspaces.turn",
    );
    expect(out).not.toContain("ghp_abc");
    expect(out).not.toContain("secret");
    expect(out).not.toContain("abc.def.ghi");
  });

  it("truncates huge lines to a stub", () => {
    const out = redactLine(
      JSON.stringify({
        type: "tool.execution_complete",
        id: "e1",
        data: {
          a: "x".repeat(40_000),
          b: Array.from(
            {
              length: 40,
            },
            () => "y".repeat(30_000),
          ),
        },
      }),
      "workspaces.turn",
    );
    expect(JSON.parse(out ?? "{}")).toEqual({
      type: "tool.execution_complete",
      id: "e1",
      data: {
        truncated: true,
      },
    });
  });
});

describe("lost messages", () => {
  const clocked = async () => {
    let t = Date.parse("2026-01-01T00:00:00Z");
    const core = createCore({
      now: () => new Date(t),
      namespaces,
    });
    await core.workspaces.create(ctx, "n", "w", {});
    const sent = await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    const id = sent.ok ? sent.value.id : "";
    await core.messages.next(ctx, "n", "w", 0);
    return {
      core,
      id,
      advance: (ms: number) => {
        t += ms;
      },
      status: async () => {
        const list = await core.messages.list(ctx, "n", "w");
        return list.ok ? list.value.items[0] : undefined;
      },
    };
  };

  it("fails running messages whose heartbeat is older than two minutes", async () => {
    const { core, id, advance, status } = await clocked();
    advance(90_000);
    expect(await core.messages.heartbeat(ctx, "n", "w", id)).toMatchObject({
      ok: true,
    });
    advance(90_000);
    expect(await core.reaper.sweepLostMessages(ctx)).toEqual({
      ok: true,
      value: 0,
    });
    advance(60_000);
    expect(await core.reaper.sweepLostMessages(ctx)).toEqual({
      ok: true,
      value: 1,
    });
    expect(await status()).toMatchObject({
      status: "failed",
      error: "lost: the agent stopped responding",
    });
    expect((await core.messages.heartbeat(ctx, "n", "w", id)).ok).toBe(false);
  });

  it("accepts the same result twice but not one for a lost message", async () => {
    const { core, id } = await clocked();
    const done = await core.messages.complete(ctx, "n", "w", id, {
      answer: "a",
    });
    expect(done.ok).toBe(true);
    expect(
      await core.messages.complete(ctx, "n", "w", id, {
        answer: "a",
      }),
    ).toEqual(done);
    expect(
      await core.messages.complete(ctx, "n", "w", id, {
        answer: "b",
      }),
    ).toMatchObject({
      ok: false,
      error: {
        kind: "Conflict",
      },
    });

    const lost = await clocked();
    lost.advance(121_000);
    await lost.core.reaper.sweepLostMessages(ctx);
    expect(
      await lost.core.messages.complete(ctx, "n", "w", lost.id, {
        answer: "late",
      }),
    ).toMatchObject({
      ok: false,
      error: {
        kind: "Conflict",
      },
    });
  });

  it("stores usage from the turn's events and timings when it finishes", async () => {
    const { core, id, advance, status } = await clocked();
    await core.messages.appendEvents(ctx, "n", "w", [
      JSON.stringify({
        type: "session.usage_record",
        timestamp: "2026-01-01T00:00:01Z",
        data: {
          usage: {
            model: "m",
            initiator: "user",
            cost: 1,
            duration: 800,
            inputTokens: 10,
            outputTokens: 2,
            copilotUsage: {
              totalNanoAiu: 1e9,
            },
          },
        },
      }),
    ]);
    advance(5000);
    await core.messages.complete(ctx, "n", "w", id, {
      answer: "a",
    });
    expect(await status()).toMatchObject({
      usage: {
        aic: 1,
        premiumRequests: 1,
        llm: {
          calls: 1,
        },
      },
      timings: {
        queueMs: 0,
        runMs: 5000,
        wallMs: 5000,
      },
    });
    expect(await status()).not.toHaveProperty("sessionOffset");

    // The next message only counts its own events.
    const next = await core.messages.send(ctx, "n", "w", {
      text: "again",
    });
    const nextId = next.ok ? next.value.id : "";
    await core.messages.next(ctx, "n", "w", 0);
    await core.messages.complete(ctx, "n", "w", nextId, {
      answer: "b",
    });
    const list = await core.messages.list(ctx, "n", "w");
    expect(list.ok && list.value.items[1]?.usage).toBeUndefined();
    const metrics = await core.metrics.get(ctx, "n", "w");
    expect(metrics).toMatchObject({
      ok: true,
      value: {
        totals: {
          messages: 2,
          done: 2,
          metered: 1,
          aic: 1,
          activeMs: 5000,
        },
      },
    });
  });
});

describe("observer", () => {
  it("is told about finished messages and box operations, and can't break them", async () => {
    const seen: string[] = [];
    const core = createCore({
      namespaces,
      observer: {
        messageFinished: ({ message, events }) => {
          seen.push(`message ${message.status} ${events.length}`);
          throw new Error("observer bug");
        },
        lifecycleRecorded: ({ event }) => {
          seen.push(`lifecycle ${event.kind}`);
        },
      },
    });
    await core.workspaces.create(ctx, "n", "w", {});
    const sent = await core.messages.send(ctx, "n", "w", {
      text: "hi",
    });
    await core.messages.next(ctx, "n", "w", 0);
    await core.messages.appendEvents(ctx, "n", "w", [
      JSON.stringify({
        type: "assistant.turn_start",
      }),
    ]);
    const done = await core.messages.complete(ctx, "n", "w", sent.ok ? sent.value.id : "", {
      answer: "a",
    });
    expect(done.ok).toBe(true);
    expect(seen).toEqual([
      "lifecycle create",
      "message done 1",
    ]);
  });
});
