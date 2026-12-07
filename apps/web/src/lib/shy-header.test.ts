import { describe, expect, it } from "vitest";
import { SETTLE_MS, type ShyState, shyStep } from "./shy-header.js";

const base: ShyState = {
  hidden: false,
  lastY: 500,
  settleUntil: 0,
};

describe("shyStep", () => {
  it("hides after a downward move over 8px and shows after an upward one", () => {
    const down = shyStep(base, 509, 1000, false);
    expect(down).toEqual({
      hidden: true,
      lastY: 509,
      settleUntil: 1000 + SETTLE_MS,
    });
    expect(shyStep(down, 500, 2000, false).hidden).toBe(false);
  });

  it("ignores small moves without moving the baseline", () => {
    expect(shyStep(base, 508, 1000, false)).toBe(base);
  });

  it("only resets the baseline while settling", () => {
    const s = {
      ...base,
      settleUntil: 2000,
    };
    expect(shyStep(s, 900, 1000, false)).toEqual({
      ...s,
      lastY: 900,
    });
  });

  it("always shows near the top or with focus in the bar", () => {
    const hidden = {
      ...base,
      hidden: true,
    };
    expect(shyStep(hidden, 80, 1000, false).hidden).toBe(false);
    expect(shyStep(hidden, 900, 1000, true).hidden).toBe(false);
  });
});
