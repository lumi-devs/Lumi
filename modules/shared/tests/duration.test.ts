import { describe, expect, it } from "vitest";
import {
  formatDuration,
  parseDurationAmount,
  parseDurationStrict,
} from "../duration.js";

describe("shared duration parsing", () => {
  it("parses combined and fractional units", () => {
    expect(parseDurationStrict("1h30m")).toBe(5_400_000);
    expect(parseDurationStrict("2d 12h")).toBe(216_000_000);
    expect(parseDurationStrict("1.5h")).toBe(5_400_000);
  });

  it("treats a bare number as the requested unit", () => {
    expect(parseDurationAmount("45", { bareNumberUnit: "m" })).toBe(2_700_000);
    expect(parseDurationAmount("30", { bareNumberUnit: "s" })).toBe(30_000);
    expect(parseDurationAmount("30")).toBeNull();
  });

  it("enforces the maximum and rejects malformed input", () => {
    const max = 28 * 24 * 60 * 60_000;
    expect(parseDurationAmount("7d", { maxMs: max })).toBe(604_800_000);
    expect(parseDurationAmount("29d", { maxMs: max })).toBeNull();
    expect(parseDurationAmount("soon")).toBeNull();
    expect(parseDurationAmount("30s later")).toBeNull();
    expect(parseDurationAmount("0s")).toBeNull();
  });

  it("formats milliseconds compactly", () => {
    expect(formatDuration(30_000)).toBe("30s");
    expect(formatDuration(5_400_000)).toBe("1h 30m");
    expect(formatDuration(604_800_000)).toBe("1w");
  });
});
