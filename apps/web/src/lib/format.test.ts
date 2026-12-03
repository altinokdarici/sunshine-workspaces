import { describe, expect, it } from "vitest";
import {
  dotVariant,
  listQuery,
  parseLabels,
  pollDelay,
  relativeTime,
  shortRelative,
  stateTone,
} from "./format.js";

describe("relativeTime", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  it("formats past and future", () => {
    expect(relativeTime("2026-01-10T11:55:00Z", now)).toBe("5 minutes ago");
    expect(relativeTime("2026-01-13T12:00:00Z", now)).toBe("in 3 days");
    expect(relativeTime("2026-01-10T12:00:10Z", now)).toBe("just now");
  });
  it("returns unparseable input unchanged", () => {
    expect(relativeTime("nope", now)).toBe("nope");
  });
});

describe("stateTone / pollDelay", () => {
  it("maps states to tones", () => {
    expect(stateTone("ready")).toBe("ok");
    expect(stateTone("creating")).toBe("running");
    expect(stateTone("hibernated")).toBe("queued");
    expect(stateTone("failed")).toBe("fail");
    expect(stateTone("deleting")).toBe("warn");
  });
  it("polls faster while anything is in flight", () => {
    expect(
      pollDelay([
        "ready",
        "hibernated",
      ]),
    ).toBe(20_000);
    expect(
      pollDelay([
        "ready",
        "creating",
      ]),
    ).toBe(5_000);
  });
});

describe("listQuery", () => {
  it("maps q to prefix and skips empty values", () => {
    expect(listQuery({})).toBe("");
    expect(
      listQuery({
        q: " pr-1 ",
        state: "ready",
        cursor: "c",
      }),
    ).toBe("?prefix=pr-1&state=ready&cursor=c");
  });
});

describe("parseLabels", () => {
  it("parses comma separated pairs", () => {
    expect(parseLabels("a=1, b = x=y\n")).toEqual({
      a: "1",
      b: "x=y",
    });
  });
  it("rejects items without a name", () => {
    expect(parseLabels("=1")).toBeTypeOf("string");
  });
});

describe("shortRelative", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  it("formats compactly", () => {
    expect(shortRelative("2026-01-10T11:55:00Z", now)).toBe("5m ago");
    expect(shortRelative("2026-01-24T12:00:00Z", now)).toBe("in 14d");
    expect(shortRelative("2026-01-10T12:00:20Z", now)).toBe("now");
  });
});

describe("dotVariant", () => {
  it("picks a dot shape per state", () => {
    expect(dotVariant("running")).toBe("live");
    expect(dotVariant("hibernated")).toBe("hollow");
    expect(dotVariant("deleting")).toBe("closed");
    expect(dotVariant("ready")).toBe("solid");
  });
});
