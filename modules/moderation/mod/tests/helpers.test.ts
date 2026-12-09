import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { parseUserIds, recordCase } from "../helpers.js";
import { readRecentReasons } from "../reasons.js";

function servicesWithCases(createCase: ReturnType<typeof vi.fn>) {
  return createMockModuleServices({
    moduleName: "mod",
    modlog: {
      registerCaseType: vi.fn(),
      createCase,
      closeCase: vi.fn(async () => null),
      listExpiredCases: vi.fn(async () => []),
    } as never,
  });
}

const record = {
  id: "case-1",
  caseNumber: 1,
  guildId: "guild-1",
  action: "BAN",
  targetId: "target-1",
  moderatorId: "mod-1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

describe("parseUserIds", () => {
  it("keeps bare snowflakes", () => {
    expect(parseUserIds("123456789012345678")).toEqual([
      "123456789012345678",
    ]);
    expect(
      parseUserIds("123456789012345678, 987654321098765432"),
    ).toEqual(["123456789012345678", "987654321098765432"]);
  });

  it("extracts both mention forms", () => {
    expect(
      parseUserIds("<@123456789012345678> <@!987654321098765432>"),
    ).toEqual(["123456789012345678", "987654321098765432"]);
  });

  it("deduplicates mentions and bare ids", () => {
    expect(
      parseUserIds("<@123456789012345678> 123456789012345678"),
    ).toEqual(["123456789012345678"]);
  });

  it("drops junk tokens", () => {
    expect(parseUserIds("everyone <@123> nope 12345")).toEqual([]);
  });
});

describe("recordCase", () => {
  it("creates cases through the modlog service and remembers the reason", async () => {
    const createCase = vi.fn(async () => record);
    const services = servicesWithCases(createCase);

    const result = await recordCase(services, {
      guildId: "guild-1",
      action: "ban",
      targetId: "target-1",
      moderatorId: "mod-1",
      reason: "Spam",
    });

    expect(result).toEqual({ ok: true, record });
    expect(createCase).toHaveBeenCalledWith({
      guildId: "guild-1",
      action: "ban",
      targetId: "target-1",
      moderatorId: "mod-1",
      reason: "Spam",
    });
    await expect(readRecentReasons(services, "guild-1")).resolves.toEqual([
      "Spam",
    ]);
  });

  it("retries once and reports the failure", async () => {
    const createCase = vi.fn(async () => {
      throw new Error("store down");
    });
    const services = servicesWithCases(createCase);

    const result = await recordCase(services, {
      guildId: "guild-1",
      action: "kick",
      targetId: "target-1",
      moderatorId: "mod-1",
      reason: "Raid",
    });

    expect(createCase).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ ok: false, error: "store down" });
  });

  it("fails explicitly when no modlog service is available", async () => {
    const services = createMockModuleServices({ moduleName: "mod" });

    const result = await recordCase(services, {
      guildId: "guild-1",
      action: "warn",
      targetId: "target-1",
      moderatorId: "mod-1",
    });

    expect(result).toEqual({
      ok: false,
      error: "modlog service unavailable",
    });
  });
});
