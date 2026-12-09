import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { Guild, GuildMember } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import type { ModerationConfig, WarnThreshold } from "../config.js";
import { applyWarnEscalation } from "../escalation.js";

const config: ModerationConfig = {
  quarantineRoleId: null,
  maxTargets: 10,
  immuneRoleIds: [],
  warnThresholds: {},
  appealsEnabled: true,
  appealChannelId: null,
  appealCooldownHours: 24,
  reconcileEnabled: false,
  reconcileWindowMinutes: 60,
  restrictionRoles: {
    attachments: [],
    embeds: [],
    emoji: [],
    voice: [],
    threads: [],
  },
  restrictionDefaultMinutes: 1440,
};

interface MemberStub {
  id: string;
  moderatable: boolean;
  kickable: boolean;
  bannable: boolean;
  manageable: boolean;
  timeout: ReturnType<typeof vi.fn>;
  kick: ReturnType<typeof vi.fn>;
}

function member(overrides: Partial<MemberStub> = {}): GuildMember {
  return {
    id: "target",
    moderatable: true,
    kickable: true,
    bannable: true,
    manageable: true,
    timeout: vi.fn(async () => undefined),
    kick: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as GuildMember;
}

function guild(
  ban: ReturnType<typeof vi.fn>,
): Guild {
  return { id: "guild-1", members: { ban } } as unknown as Guild;
}

function unknownThreshold(action: string): WarnThreshold {
  return { action, duration: null } as unknown as WarnThreshold;
}

function caseRecord(caseNumber = 1) {
  return {
    id: `case-${caseNumber}`,
    caseNumber,
    guildId: "guild-1",
    action: "BAN",
    targetId: "target",
    moderatorId: "bot-1",
    createdAt: new Date(),
  };
}

function servicesWithCases(createCase: ReturnType<typeof vi.fn>) {
  return createMockModuleServices({
    modlog: {
      registerCaseType: vi.fn(),
      createCase,
      closeCase: vi.fn(async () => null),
      listExpiredCases: vi.fn(async () => []),
    } as never,
    db: {
      moderation: {
        findActive: vi.fn(async () => null),
      } as never,
    },
  });
}

describe("warn escalation", () => {
  it("performs no action when no branch matches", async () => {
    const createCase = vi.fn(async () => caseRecord());
    const services = servicesWithCases(createCase);
    const ban = vi.fn(async () => undefined);
    const target = member();

    const result = await applyWarnEscalation({
      services,
      guild: guild(ban),
      member: target,
      threshold: unknownThreshold("purge"),
      warnCount: 3,
      config,
      botId: "bot-1",
      caseLink: {},
    });

    expect(result).toBe("no action matched: purge");
    expect(ban).not.toHaveBeenCalled();
    expect(target.timeout).not.toHaveBeenCalled();
    expect(target.kick).not.toHaveBeenCalled();
    expect(createCase).not.toHaveBeenCalled();
  });

  it("bans and records an automatic case for a ban threshold", async () => {
    const createCase = vi.fn(async () => caseRecord());
    const services = servicesWithCases(createCase);
    const ban = vi.fn(async () => undefined);

    const result = await applyWarnEscalation({
      services,
      guild: guild(ban),
      member: member(),
      threshold: { action: "ban", duration: null },
      warnCount: 4,
      config,
      botId: "bot-1",
      caseLink: {},
    });

    expect(result).toBe("ban");
    expect(ban).toHaveBeenCalledTimes(1);
    expect(createCase).toHaveBeenCalledTimes(1);
    expect(createCase).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ban",
        metadata: { automatic: true, warnCount: 4 },
      }),
    );
  });

  it("reports a failed ban without recording a case", async () => {
    const createCase = vi.fn(async () => caseRecord());
    const services = servicesWithCases(createCase);
    const ban = vi.fn(async () => undefined);

    const result = await applyWarnEscalation({
      services,
      guild: guild(ban),
      member: member({ bannable: false }),
      threshold: { action: "ban", duration: null },
      warnCount: 4,
      config,
      botId: "bot-1",
      caseLink: {},
    });

    expect(result).toBe("ban failed - my role is too low");
    expect(ban).not.toHaveBeenCalled();
    expect(createCase).not.toHaveBeenCalled();
  });

  it("records the case even when the discord action happened first", async () => {
    const order: string[] = [];
    const createCase = vi.fn(async () => {
      order.push("case");
      return caseRecord();
    });
    const services = servicesWithCases(createCase);
    const target = member({
      kick: vi.fn(async () => {
        order.push("kick");
        return undefined;
      }),
    });

    const result = await applyWarnEscalation({
      services,
      guild: guild(vi.fn()),
      member: target,
      threshold: { action: "kick", duration: null },
      warnCount: 2,
      config,
      botId: "bot-1",
      caseLink: {},
    });

    expect(result).toBe("kick");
    expect(order).toEqual(["kick", "case"]);
  });

  it("records a timeout case with an expiry so the sweep can close it", async () => {
    const createCase = vi.fn(async () => caseRecord());
    const services = servicesWithCases(createCase);
    const target = member();

    const before = Date.now();
    const result = await applyWarnEscalation({
      services,
      guild: guild(vi.fn()),
      member: target,
      threshold: { action: "timeout", duration: 30 },
      warnCount: 3,
      config,
      botId: "bot-1",
      caseLink: {},
    });
    const after = Date.now();

    expect(result).toBe("timeout");
    expect(target.timeout).toHaveBeenCalledWith(
      30 * 60 * 1000,
      "Automatic action after 3 warnings",
    );

    const [[input]] = createCase.mock.calls as unknown as Array<
      [{ action: string; durationMs: number; expiresAt: Date }]
    >;
    expect(input.action).toBe("timeout");
    expect(input.durationMs).toBe(30 * 60 * 1000);
    expect(input.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 30 * 60 * 1000,
    );
    expect(input.expiresAt.getTime()).toBeLessThanOrEqual(
      after + 30 * 60 * 1000,
    );
  });
});
