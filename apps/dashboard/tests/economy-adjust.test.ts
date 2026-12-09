import { describe, expect, it } from "vitest";
import { EconomyAdjustSchema } from "../src/lib/server/economy.js";

const ValidAdjust = {
  targetId: "223456789012345678",
  action: "add",
  amount: "250",
  reason: "Event prize",
  operationId: "3f1c2a34-5678-4abc-9def-0123456789ab",
};

describe("economy adjust input", () => {
  it("accepts a whole-number adjustment", () => {
    const parsed = EconomyAdjustSchema.safeParse(ValidAdjust);
    expect(parsed.success).toBe(true);
  });

  it("rejects decimals, separators, negatives, and empty amounts", () => {
    for (const amount of ["1.5", "1,000", "-5", "", "  "]) {
      const parsed = EconomyAdjustSchema.safeParse({
        ...ValidAdjust,
        amount,
      });
      expect(parsed.success, `amount ${JSON.stringify(amount)}`).toBe(false);
    }
  });

  it("rejects a reason over 200 characters and an unknown action", () => {
    expect(
      EconomyAdjustSchema.safeParse({
        ...ValidAdjust,
        reason: "x".repeat(201),
      }).success,
    ).toBe(false);
    expect(
      EconomyAdjustSchema.safeParse({ ...ValidAdjust, action: "grant" })
        .success,
    ).toBe(false);
  });

  it("rejects a target id that is not a snowflake", () => {
    expect(
      EconomyAdjustSchema.safeParse({ ...ValidAdjust, targetId: "abc" })
        .success,
    ).toBe(false);
  });

  it("requires the idempotency key submitted with the form", () => {
    expect(
      EconomyAdjustSchema.safeParse({ ...ValidAdjust, operationId: "" })
        .success,
    ).toBe(false);
    expect(
      EconomyAdjustSchema.safeParse({ ...ValidAdjust, operationId: "retry" })
        .success,
    ).toBe(false);
  });
});
