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
