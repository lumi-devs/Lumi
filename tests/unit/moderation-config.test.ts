import { describe, expect, it } from "vitest";
import { getModerationConfig } from "../../modules/moderation/mod/config.ts";

function services(stored: unknown) {
  return {
    moduleConfig: {
      read: async () => stored,
    },
  };
}

const RoleA = "111111111111111111";
const RoleB = "222222222222222222";

describe("getModerationConfig", () => {
  it("uses defaults when nothing is stored", async () => {
    await expect(
      getModerationConfig(services(undefined), "guild"),
    ).resolves.toEqual({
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
    });
  });

  it("clamps limits and filters invalid role IDs", async () => {
    const config = await getModerationConfig(
      services({
        quarantineRoleId: "not-a-role",
        maxTargets: 500,
        immuneRoleIds: [RoleA, RoleA, RoleB, "invalid"],
      }),
      "guild",
    );

    expect(config.quarantineRoleId).toBeNull();
    expect(config.maxTargets).toBe(100);
    expect(config.immuneRoleIds).toEqual([RoleA, RoleB]);
  });

  it("normalizes restriction roles and rejects unknown types", async () => {
    const config = await getModerationConfig(
      services({
        restrictionRoles: {
          attachments: [RoleA, RoleA, RoleB, "invalid"],
          voice: [RoleB],
          unknown: [RoleA],
          emoji: "nope",
        },
        restrictionDefaultMinutes: 0,
      }),
      "guild",
    );

    expect(config.restrictionRoles.attachments).toEqual([RoleA, RoleB]);
    expect(config.restrictionRoles.voice).toEqual([RoleB]);
    expect(config.restrictionRoles.embeds).toEqual([]);
    expect(config.restrictionRoles.emoji).toEqual([]);
    expect(
      Object.hasOwn(config.restrictionRoles, "unknown"),
    ).toBe(false);
    expect(config.restrictionDefaultMinutes).toBe(1);
  });

  it("parses warn thresholds and normalizes timeout durations", async () => {    const config = await getModerationConfig(
      services({
        warnThresholds: {
          "3": { action: "timeout", duration: 30 },
          "5": { action: "kick" },
          "7": { action: "ban", duration: 120 },
          "8": { action: "quarantine" },
          "0": { action: "ban" },
          nope: { action: "kick" },
          "9": { action: "delete" },
        },
      }),
      "guild",
    );

    expect(config.warnThresholds).toEqual({
      "3": { action: "timeout", duration: 60 },
      "5": { action: "kick", duration: null },
      "7": { action: "ban", duration: null },
      "8": { action: "quarantine", duration: null },
    });
  });
});
