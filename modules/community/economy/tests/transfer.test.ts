import { describe, expect, it } from "vitest";
import { transferFee } from "../config.js";

describe("transfer tax", () => {
  it("rounds the percentage tax to the nearest whole unit", () => {
    expect(transferFee(333n, 0.05)).toBe(17n);
    expect(transferFee(100n, 0.05)).toBe(5n);
    expect(transferFee(1n, 0.01)).toBe(0n);
    expect(transferFee(50n, 0.5)).toBe(25n);
  });

  it("never charges more than the transferred amount", () => {
    expect(transferFee(10n, 1)).toBe(10n);
    expect(transferFee(10n, 5)).toBe(10n);
    expect(transferFee(10n, -1)).toBe(0n);
  });

  it("disables the tax at a zero rate", () => {
    expect(transferFee(1_000n, 0)).toBe(0n);
  });
});
