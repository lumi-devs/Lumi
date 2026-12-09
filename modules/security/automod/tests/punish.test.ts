import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { executeAutomodPunishment } from "../punish.js";

const guildId = "123456789012345678";
const memberId = "111111111111111111";

function caseRecord(caseNumber: number) {
  return {
    id: `case-${caseNumber}`,
    caseNumber,
    guildId,
    action: "TIMEOUT",
    targetId: memberId,
    moderatorId: "bot-user-id",
    createdAt: new Date(),
  };
}

function services(createCase = vi.fn(async () => caseRecord(1))) {
  return {
    createCase,
    services: createMockModuleServices({
      modlog: {
        registerCaseType: vi.fn(),
        createCase,
        closeCase: vi.fn(async () => null),
        listExpiredCases: vi.fn(async () => []),
      } as never,
    }),
  };
}

const security = {
  logChannelId: null,
  quarantineRoleId: null,
  trustedRoleIds: [],
};

function guild() {
  return {
    id: guildId,
    ownerId: "999999999999999999",
    client: { user: { id: "bot-user-id" } },
    members: { fetch: async () => null, me: null },
  };
}

describe("automod punishment cases", () => {
  it("records a timeout case with an automatic flag and an expiry", async () => {
    const timeout = vi.fn(async () => ({}));
    const { services: mock, createCase } = services();

    const result = await executeAutomodPunishment({
      services: mock,
      guild: guild() as never,
      security,
      member: { id: memberId, timeout },
      punishment: {
        kind: "timeout",
        minutes: 5,
        reason: "Automod heat 40",
      },
    });

    expect(result).toEqual({ outcome: "timed out", heatCleared: true });
    expect(timeout).toHaveBeenCalledWith(300_000, "Automod heat 40");
    expect(createCase).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId,
        action: "timeout",
        targetId: memberId,
        reason: "Automod heat 40",
        durationMs: 300_000,
        expiresAt: expect.any(Date),
        metadata: { automatic: true, source: "automod" },
      }),
    );
  });

  it("records the filter reason for a filter timeout", async () => {
    const { services: mock, createCase } = services();

    await executeAutomodPunishment({
      services: mock,
      guild: guild() as never,
      security,
      member: { id: memberId, timeout: async () => ({}) },
      punishment: {
        kind: "filter-timeout",
        minutes: 10,
        reason: "Automod filter: term:raid",
      },
    });

    expect(createCase).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "Automod filter: term:raid",
        metadata: { automatic: true, source: "automod" },
      }),
    );
  });

  it("does not record a case when the timeout fails", async () => {
    const { services: mock, createCase } = services();

    const result = await executeAutomodPunishment({
      services: mock,
      guild: guild() as never,
      security,
      member: {
        id: memberId,
        timeout: async () => {
          throw new Error("missing permissions");
        },
      },
      punishment: {
        kind: "timeout",
        minutes: 5,
        reason: "Automod heat 40",
      },
    });

    expect(result).toEqual({ outcome: "failed", heatCleared: false });
    expect(createCase).not.toHaveBeenCalled();
  });

  it("fails quarantine loudly when no quarantine role is configured", async () => {
    const { services: mock, createCase } = services();

    const result = await executeAutomodPunishment({
      services: mock,
      guild: guild() as never,
      security,
      member: { id: memberId, timeout: async () => ({}) },
      punishment: { kind: "quarantine", reason: "Automod heat 60" },
    });

    expect(result).toEqual({ outcome: "failed", heatCleared: false });
    expect(createCase).not.toHaveBeenCalled();
  });

  it("reports warnings back to the caller without a case", async () => {
    const { services: mock, createCase } = services();

    const result = await executeAutomodPunishment({
      services: mock,
      guild: guild() as never,
      security,
      member: { id: memberId, timeout: async () => ({}) },
      punishment: { kind: "warn", reason: "Automod heat 20" },
    });

    expect(result).toEqual({ outcome: "warned", heatCleared: false });
    expect(createCase).not.toHaveBeenCalled();
  });
});
