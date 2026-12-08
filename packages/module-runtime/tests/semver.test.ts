import { describe, expect, it } from "vitest";
import { isValidRange, satisfiesRange } from "../src/semver.js";

describe("satisfiesRange", () => {
  it.each([
    ["2.3.1", "^2.0.0", true],
    ["3.0.0", "^2.0.0", false],
    ["1.5.0", "^2.0.0", false],
    ["2.0.0", ">=2.0.0", true],
    ["2.0.9", "<=2.0.9", true],
    ["2.1.0", "<2.1.0", false],
    ["2.1.0", ">2.0.0", true],
    ["2.0.0", "2.0.0", true],
    ["2.0.0", "*", true],
    ["1.2.9", "~1.2.0", true],
    ["1.3.0", "~1.2.0", false],
    ["3.1.0", "^2.0.0 || ^3.0.0", true],
    ["2.4.0", ">=2.0.0 <2.5.0", true],
    ["2.6.0", ">=2.0.0 <2.5.0", false],
  ])("checks %s against %s", (version, range, expected) => {
    expect(satisfiesRange(version, range)).toBe(expected);
  });

  it("fails closed on unparsable input", () => {
    for (const range of ["", " ", "banana", "^x", "||", ">=2.0.0 ||"]) {
      expect(satisfiesRange("2.0.0", range)).toBe(false);
      expect(isValidRange(range)).toBe(false);
    }
    expect(satisfiesRange("not-a-version", "^2.0.0")).toBe(false);
  });

  it("accepts the ranges used by manifests", () => {
    for (const range of ["^2.0.0", "2.0.0", "<3.0.0", "<=2.0.9", "*"]) {
      expect(isValidRange(range)).toBe(true);
    }
  });
});
