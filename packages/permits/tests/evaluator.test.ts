import { parseCron } from "@lumi/cron";
import { describe, expect, it } from "vitest";
import {
  evaluateNodeMatch,
  isBotOwner,
  isPermitValid,
  setApplicationOwnerIds,
} from "../src/evaluator.js";

describe("Permit Evaluator", () => {
  describe("evaluateNodeMatch", () => {
    it("should match exact node", () => {
      expect(evaluateNodeMatch("mod.ban", "mod.ban")).toBe(true);
    });

    it("should match wildcard", () => {
      expect(evaluateNodeMatch("*", "mod.ban")).toBe(true);
      expect(evaluateNodeMatch("*", "admin.config")).toBe(true);
    });

    it("should match namespace wildcard", () => {
      expect(evaluateNodeMatch("mod.*", "mod.ban")).toBe(true);
      expect(evaluateNodeMatch("mod.*", "mod.kick")).toBe(true);
      expect(evaluateNodeMatch("mod.*", "admin.ban")).toBe(false);
    });

    it("should match nested namespace", () => {
      expect(evaluateNodeMatch("mod.*", "mod")).toBe(true);
      expect(evaluateNodeMatch("admin.config.*", "admin.config.users")).toBe(
        true,
      );
    });

    it("should not match partial", () => {
      expect(evaluateNodeMatch("mod.ban", "mod.ban.extra")).toBe(false);
    });
  });

  describe("isBotOwner", () => {
    it("should be a function", () => {
      expect(typeof isBotOwner).toBe("function");
    });

    it("should return false for non-owner when OWNER_IDS not set", () => {
      expect(isBotOwner("999")).toBe(false);
    });

    it("should recognize Discord application owners registered at runtime", () => {
      setApplicationOwnerIds(["app-owner-1"]);
      expect(isBotOwner("app-owner-1")).toBe(true);
      expect(isBotOwner("999")).toBe(false);
      setApplicationOwnerIds([]);
    });
  });

  describe("Schedule/Cron", () => {
    it("should parse cron expressions", () => {
      const parsed = parseCron("0 9 * * 1-5");
      expect(parsed.minute).toEqual([0]);
      expect(parsed.hour).toEqual([9]);
      expect(parsed.dayOfWeek).toEqual([1, 2, 3, 4, 5]);
    });

    it("should parse every minute cron", () => {
      const parsed = parseCron("* * * * *");
      expect(parsed.minute).toEqual(Array.from({ length: 60 }, (_, i) => i));
      expect(parsed.hour).toEqual(Array.from({ length: 24 }, (_, i) => i));
    });

    it("should parse hourly cron", () => {
      const parsed = parseCron("0 * * * *");
      expect(parsed.minute).toEqual([0]);
      expect(parsed.hour).toEqual(Array.from({ length: 24 }, (_, i) => i));
    });
  });

  describe("isPermitValid", () => {
    const permit = (overrides: Record<string, unknown> = {}) => ({
      expiresAt: null,
      schedule: null,
      timezone: null,
      ...overrides,
    });

    it("rejects expired permits", () => {
      expect(
        isPermitValid(
          permit({ expiresAt: new Date(Date.now() - 1000) }),
          new Date(),
        ),
      ).toBe(false);
    });

    it("accepts permits without expiry", () => {
      expect(isPermitValid(permit(), new Date())).toBe(true);
    });

    it("enforces the cron schedule", () => {
      const at = new Date("2026-01-01T10:00:00Z");
      expect(
        isPermitValid(
          permit({ schedule: "0 9 * * *", timezone: "UTC" }),
          at,
        ),
      ).toBe(false);
      expect(
        isPermitValid(
          permit({ schedule: "0 10 * * *", timezone: "UTC" }),
          at,
        ),
      ).toBe(true);
    });
  });
});
