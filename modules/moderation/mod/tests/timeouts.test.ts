import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import {
  closeExpiredTimeoutCases,
  recordTimeoutCase,
} from "../timeouts.js";

function caseRecord(caseNumber: number, guildId = "guild-1") {
  return {
    id: `case-${caseNumber}`,
    caseNumber,
    guildId,
    action: "TIMEOUT",
    targetId: "target-1",
    moderatorId: "bot-1",
    createdAt: new Date(),
  };
}

describe("timeout cases", () => {
  it("closes the previous active timeout before recording a renewal", async () => {
    const createCase = vi.fn(async () => caseRecord(2));
    const closeCase = vi.fn(async () => caseRecord(1));
    const findActive = vi.fn(async () => ({ id: "case-1", caseNumber: 1 }));
    const services = createMockModuleServices({
      modlog: {
        registerCaseType: vi.fn(),
        createCase,
        closeCase,
        listExpiredCases: vi.fn(async () => []),
      } as never,
      db: { moderation: { findActive } as never },
    });

    const result = await recordTimeoutCase(services, {
      guildId: "guild-1",
      targetId: "target-1",
      moderatorId: "mod-1",
      reason: "renewed",
      durationMs: 10 * 60_000,
    });

    expect(result.ok).toBe(true);
    expect(findActive).toHaveBeenCalledWith("guild-1", "timeout", "target-1");
    expect(closeCase).toHaveBeenCalledWith({
      guildId: "guild-1",
      caseId: "case-1",
      reason: "Replaced by a new timeout",
    });
    expect(createCase).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "timeout",
        durationMs: 10 * 60_000,
      }),
    );
  });

  it("closes only the expired cases returned by the service", async () => {
    const expired = [caseRecord(1), caseRecord(2, "guild-2")];
    const listExpiredCases = vi.fn(async () => expired);
    const closeCase = vi
      .fn()
      .mockResolvedValueOnce(caseRecord(1))
      .mockResolvedValueOnce(null);
    const services = createMockModuleServices({
      modlog: {
        registerCaseType: vi.fn(),
        createCase: vi.fn(),
        closeCase,
        listExpiredCases,
      } as never,
    });
    const now = new Date("2026-01-01T00:00:00.000Z");

    const closed = await closeExpiredTimeoutCases(services, now);

    expect(closed).toBe(1);
    expect(listExpiredCases).toHaveBeenCalledWith({
      action: "timeout",
      before: now,
      limit: 200,
    });
    expect(closeCase).toHaveBeenCalledTimes(2);
    expect(closeCase).toHaveBeenNthCalledWith(1, {
      guildId: "guild-1",
      caseId: "case-1",
      reason: "Timeout expired",
      expiresBefore: now,
    });
    expect(closeCase).toHaveBeenNthCalledWith(2, {
      guildId: "guild-2",
      caseId: "case-2",
      reason: "Timeout expired",
      expiresBefore: now,
    });
  });
});
