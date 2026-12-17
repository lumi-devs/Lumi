import {
  type CommandDefinition,
  defineModule,
  findInvites,
  findLinks,
  isSnowflake,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  safeRegexTest,
} from "@lumi/module-kit";
import { ephemeralCard, makeErrorCard, settingsCard } from "@lumi/ui";
import { type GuildMember, SlashCommandBuilder } from "discord.js";
import { z } from "zod";
import { requireGuildId } from "../../shared/guards.js";
import { warnInvalidRegexPatterns } from "../../shared/regex-warnings.js";
import {
  applyJoinAction,
  incrementWindow,
  isTrusted,
  type JoinAction,
  readModuleConfig,
  securityCard,
  securityCounterStoreHealthy,
  securityKey,
  sendSecurityLog,
} from "../../shared/security.js";
import { getSecurityConfig } from "../../shared/security-config.js";
import {
  counterStoreLabel,
  gateLabel,
  joinActionLabel,
} from "../../shared/security-ui.js";
import {
  countLabel,
  knownRoleMentions,
  windowLabel,
} from "../../shared/ui-text.js";

const ModuleName = "join-gate";

const JoinGateConfigSchema = z.object({
  minAccountAgeHours: z.number().int().min(0).max(8760).default(0),
  raidJoinCount: z.number().int().min(3).max(100).default(10),
  raidWindowSeconds: z.number().int().min(5).max(300).default(30),
  raidAction: z.enum(["kick", "timeout", "quarantine"]).default("kick"),
  raidAccountType: z.enum(["all", "suspicious"]).default("all"),
  raidWarnRoleIds: z
    .array(z.string().refine(isSnowflake, "Expected a Discord snowflake ID."))
    .default([]),
  filterNoAvatarEnabled: z.boolean().default(false),
  filterNoAvatarAction: z
    .enum(["log", "kick", "timeout", "quarantine"])
    .default("log"),
  filterMinAgeEnabled: z.boolean().default(false),
  filterMinAgeHours: z.number().int().min(0).max(8760).default(0),
  filterMinAgeAction: z
    .enum(["log", "kick", "timeout", "quarantine"])
    .default("kick"),
  filterUnverifiedBotEnabled: z.boolean().default(false),
  filterUnverifiedBotAction: z
    .enum(["log", "kick", "timeout", "quarantine"])
    .default("kick"),
  filterUsernamePatternEnabled: z.boolean().default(false),
  filterUsernamePatterns: z.array(z.string()).default([]),
  filterUsernamePatternAction: z
    .enum(["log", "kick", "timeout", "quarantine"])
    .default("log"),
  filterAdvertisingEnabled: z.boolean().default(false),
  filterAdvertisingAction: z
    .enum(["log", "kick", "timeout", "quarantine"])
    .default("kick"),
});

const ActionRank: Record<JoinAction, number> = {
  log: 0,
  timeout: 1,
  kick: 2,
  quarantine: 3,
};

function accountAgeHours(member: GuildMember): number {
  return (Date.now() - member.user.createdTimestamp) / 3_600_000;
}

function memberNames(member: GuildMember): string[] {
  return member.user.globalName
    ? [member.user.username, member.user.globalName]
    : [member.user.username];
}

function hasAdvertisingName(member: GuildMember): boolean {
  return memberNames(member).some(
    (name) => findInvites(name).length > 0 || findLinks(name).length > 0,
  );
}

function isSuspicious(member: GuildMember, minAgeHours: number): boolean {
  if (!member.user.avatar) return true;
  if (accountAgeHours(member) < Math.max(minAgeHours, 24)) return true;
  return hasAdvertisingName(member);
}

function stronger(current: JoinAction, next: JoinAction): JoinAction {
  return ActionRank[next] > ActionRank[current] ? next : current;
}

function usernameMatches(member: GuildMember, patterns: string[]): boolean {
  const names = memberNames(member);
  return patterns.some((pattern) =>
    names.some((name) => safeRegexTest(pattern, name)),
  );
}

const onMemberAddListener: ListenerDefinition = {
  event: "guildMemberAdd",
  async handler(member: GuildMember, services: ModuleServices) {
    const guild = member.guild;
    if (!services.modules.isEnabled(guild.id, ModuleName)) return;
    const read = await readModuleConfig(
      services,
      guild.id,
      ModuleName,
      JoinGateConfigSchema,
      ModuleName,
    );
    if (!read.ok) return;
    const config = read.config;

    const security = await getSecurityConfig(services, guild.id);
    if (!security) return;
    if (isTrusted(member, guild, security)) return;

    if (config.filterUsernamePatternEnabled) {
      warnInvalidRegexPatterns(
        services,
        "join-gate",
        guild.id,
        "filterUsernamePatterns",
        config.filterUsernamePatterns,
      );
    }

    let joins = 0;
    if (securityCounterStoreHealthy(services)) {
      try {
        joins = await incrementWindow(
          services,
          securityKey("join-gate", "raid", guild.id),
          config.raidWindowSeconds,
        );
      } catch (error) {
        services.observability?.logger?.warn?.(
          "join-gate raid counter increment failed",
          { guildId: guild.id, error },
        );
      }
    }

    let action: JoinAction = "log";
    const reasons: string[] = [];

    if (joins >= config.raidJoinCount) {
      const suspicious = isSuspicious(member, config.minAccountAgeHours);
      if (config.raidAccountType === "all" || suspicious) {
        action = stronger(action, config.raidAction);
        reasons.push(`raid (${joins} joins/${config.raidWindowSeconds}s)`);
      }
    }

    if (config.filterNoAvatarEnabled && !member.user.avatar) {
      action = stronger(action, config.filterNoAvatarAction);
      reasons.push("no avatar");
    }

    if (
      config.filterMinAgeEnabled &&
      accountAgeHours(member) < config.filterMinAgeHours
    ) {
      action = stronger(action, config.filterMinAgeAction);
      reasons.push(`account age < ${config.filterMinAgeHours}h`);
    }

    if (
      config.filterUnverifiedBotEnabled &&
      member.user.bot &&
      !member.user.flags?.has("VerifiedBot")
    ) {
      action = stronger(action, config.filterUnverifiedBotAction);
      reasons.push("unverified bot");
    }

    if (
      config.filterUsernamePatternEnabled &&
      usernameMatches(member, config.filterUsernamePatterns)
    ) {
      action = stronger(action, config.filterUsernamePatternAction);
      reasons.push("username pattern");
    }

    if (config.filterAdvertisingEnabled && hasAdvertisingName(member)) {
      action = stronger(action, config.filterAdvertisingAction);
      reasons.push("advertising");
    }

    if (reasons.length === 0) return;

    const outcome = await applyJoinAction(
      services,
      security,
      member,
      action,
      `Join gate: ${reasons.join(", ")}`,
    );

    services.observability?.logger?.warn?.("join gate action", {
      guildId: guild.id,
      userId: member.id,
      reasons,
      action,
      outcome,
    });

    const warns =
      config.raidWarnRoleIds.length > 0
        ? knownRoleMentions(config.raidWarnRoleIds)
        : "";
    await sendSecurityLog(
      services,
      guild.id,
      securityCard(
        "Join gate stopped a member",
        [
          {
            rows: [
              { label: "Member", value: `<@${member.id}>` },
              {
                label: "Account age",
                value: `${accountAgeHours(member).toFixed(1)} hours`,
              },
              { label: "Reasons", value: reasons.join(", ") },
              { label: "Action", value: outcome },
            ],
          },
          ...(warns ? [{ label: "Alerted", rows: [warns] }] : []),
        ],
        {
          accent: outcome === "logged" ? "warning" : "danger",
          footer: `Member ID ${member.id}`,
        },
      ),
    );
  },
};

const joinGateCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("joingate")
    .setDescription("Show join gate configuration"),
  guildOnly: true,
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const guildId = await requireGuildId(
      interaction,
      "Join gate runs per server.",
    );
    if (!guildId) return;
    const read = await readModuleConfig(
      services,
      guildId,
      ModuleName,
      JoinGateConfigSchema,
      ModuleName,
    );
    if (!read.ok) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Join gate unavailable", [
            {
              label: "Why",
              value: "I could not read this server's join gate settings.",
            },
            { label: "Next", value: "Try again, then check `/lumi`." },
          ]),
        ),
      );
      return;
    }
    const config = read.config;
    const enabled = services.modules.isEnabled(guildId, ModuleName);
    const healthy = securityCounterStoreHealthy(services);
    const filterRow = (on: boolean, action: JoinAction) =>
      gateLabel(on, joinActionLabel(action));

    await interaction.reply(
      ephemeralCard(
        settingsCard(
          "Join gate",
          "Checks run the moment a member joins, before they reach a channel · settings in `/lumi`",
          [
            {
              label: "Raid detection",
              rows: [
                {
                  label: "Trigger",
                  value: `${config.raidJoinCount} joins per ${windowLabel(config.raidWindowSeconds)}`,
                },
                { label: "Action", value: joinActionLabel(config.raidAction) },
                {
                  label: "Accounts",
                  value:
                    config.raidAccountType === "all"
                      ? "Every account"
                      : "Suspicious accounts only",
                },
                {
                  label: "Alert roles",
                  value:
                    config.raidWarnRoleIds.length > 0
                      ? knownRoleMentions(config.raidWarnRoleIds)
                      : "None",
                },
                { label: "Counter store", value: counterStoreLabel(healthy) },
              ],
            },
            {
              label: "Join filters",
              rows: [
                {
                  label: "No avatar",
                  value: filterRow(
                    config.filterNoAvatarEnabled,
                    config.filterNoAvatarAction,
                  ),
                },
                {
                  label: "Minimum age",
                  value: config.filterMinAgeEnabled
                    ? `${config.filterMinAgeHours} hours → ${joinActionLabel(config.filterMinAgeAction)}`
                    : "Off",
                },
                {
                  label: "Unverified bots",
                  value: filterRow(
                    config.filterUnverifiedBotEnabled,
                    config.filterUnverifiedBotAction,
                  ),
                },
                {
                  label: "Username patterns",
                  value: config.filterUsernamePatternEnabled
                    ? `${countLabel(config.filterUsernamePatterns.length, "pattern")} → ${joinActionLabel(config.filterUsernamePatternAction)}`
                    : "Off",
                },
                {
                  label: "Advertising",
                  value: filterRow(
                    config.filterAdvertisingEnabled,
                    config.filterAdvertisingAction,
                  ),
                },
              ],
            },
          ],
          [],
          {
            statusBadge: {
              status: enabled ? "online" : "paused",
              label: enabled ? "Active" : "Off",
            },
            thumbnailUrl:
              interaction.guild?.iconURL({ size: 256 }) ?? undefined,
            footer: healthy
              ? undefined
              : "Raid joins are not counted until the counter store returns.",
          },
        ),
      ),
    );
  },
};

const joinGateModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Join Gate",
  emoji: "🚪",
  description: "On-join security filters and raid detection",
  version: "2.0.0",
  config: JoinGateConfigSchema,
  commands: [joinGateCommand],
  listeners: [onMemberAddListener],
  permitNodes: ["admin.config"],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default joinGateModule;
