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

describe("warn escalation", () => {
  it("performs no action when no branch matches", async () => {
    const create = vi.fn(async () => ({}));
    const services = createMockModuleServices({
      db: { moderation: { create } as never },
    });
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
    expect(create).not.toHaveBeenCalled();
  });

  it("bans and records a case for a ban threshold", async () => {
    const create = vi.fn(async () => ({}));
    const services = createMockModuleServices({
      db: { moderation: { create } as never },
    });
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
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("reports a failed ban without recording a case", async () => {
    const create = vi.fn(async () => ({}));
    const services = createMockModuleServices({
      db: { moderation: { create } as never },
    });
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
    expect(create).not.toHaveBeenCalled();
  });

  it("records the case even when the discord action happened first", async () => {
    const order: string[] = [];
    const create = vi.fn(async () => {
      order.push("case");
      return {};
    });
    const services = createMockModuleServices({
      db: { moderation: { create } as never },
    });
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
});
