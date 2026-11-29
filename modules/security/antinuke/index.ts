import {
  type CommandDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { ephemeralCard, makeInfoCard } from "@lumi/ui";
import {
  AuditLogEvent,
  type Guild,
  type GuildAuditLogsEntry,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import { requireGuildId } from "../../shared/guards.js";
import {
  applyResponse,
  deleteStored,
  fetchMember,
  hasPermit,
  incrementWindow,
  isTrusted,
  readModuleConfig,
  type SecurityResponse,
  securityCard,
  securityKey,
  sendSecurityLog,
  setStoredJson,
} from "../../shared/security.js";
import { getSecurityConfig } from "../core/config.js";

const ModuleName = "antinuke";

const SecurityResponseSchema = z
  .enum(["log", "quarantine", "ban"])
  .default("quarantine");

const AntiNukeConfigSchema = z.object({
  enabled: z.boolean().default(false),
  windowSeconds: z.number().int().min(10).max(600).default(60),
  maxBans: z.number().int().min(1).max(50).default(5),
  responseBans: SecurityResponseSchema,
  maxKicks: z.number().int().min(1).max(50).default(5),
  responseKicks: SecurityResponseSchema,
  maxChannelDeletes: z.number().int().min(1).max(50).default(3),
  responseChannelDeletes: SecurityResponseSchema,
  maxRoleDeletes: z.number().int().min(1).max(50).default(3),
  responseRoleDeletes: SecurityResponseSchema,
  maxWebhookCreates: z.number().int().min(1).max(50).default(3),
  responseWebhookCreates: SecurityResponseSchema,
  maxVanityChanges: z.number().int().min(1).max(10).default(1),
  responseVanity: SecurityResponseSchema,
  maxPermissionGrants: z.number().int().min(1).max(10).default(1),
  responsePermissionGrant: SecurityResponseSchema,
  maxQuarantineBypass: z.number().int().min(1).max(10).default(1),
  responseQuarantineBypass: SecurityResponseSchema,
});

type AntiNukeConfig = z.infer<typeof AntiNukeConfigSchema>;

const DangerousPermissions =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.ManageWebhooks |
  PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.KickMembers |
  PermissionFlagsBits.ModerateMembers;

function parsePermissionBits(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return BigInt(Math.trunc(value));
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    return BigInt(value);
  }
  return 0n;
}

interface Guard {
  action: string;
  max: number;
  response: SecurityResponse;
}

function guardFor(
  entry: GuildAuditLogsEntry,
  config: AntiNukeConfig,
  securityQuarantineRoleId: string | null,
): Guard | null {
  switch (entry.action) {
    case AuditLogEvent.MemberBanAdd:
      return {
        action: "ban",
        max: config.maxBans,
        response: config.responseBans,
      };
    case AuditLogEvent.MemberKick:
      return {
        action: "kick",
        max: config.maxKicks,
        response: config.responseKicks,
      };
    case AuditLogEvent.ChannelDelete:
      return {
        action: "channel-delete",
        max: config.maxChannelDeletes,
        response: config.responseChannelDeletes,
      };
    case AuditLogEvent.RoleDelete:
      return {
        action: "role-delete",
        max: config.maxRoleDeletes,
        response: config.responseRoleDeletes,
      };
    case AuditLogEvent.WebhookCreate:
      return {
        action: "webhook-create",
        max: config.maxWebhookCreates,
        response: config.responseWebhookCreates,
      };
    case AuditLogEvent.GuildUpdate: {
      const vanity = entry.changes.some(
        (change) => change.key === "vanity_url_code",
      );
      return vanity
        ? {
            action: "vanity",
            max: config.maxVanityChanges,
            response: config.responseVanity,
          }
        : null;
    }
    case AuditLogEvent.RoleUpdate: {
      const dangerousGranted = entry.changes.some((change) => {
        if (change.key !== "permissions") return false;
        const oldBits = parsePermissionBits(change.old);
        const newBits = parsePermissionBits(change.new);
        const added = newBits & ~oldBits;
        return (added & DangerousPermissions) !== 0n;
      });
      return dangerousGranted
        ? {
            action: "permission-grant",
            max: config.maxPermissionGrants,
            response: config.responsePermissionGrant,
          }
        : null;
    }
    case AuditLogEvent.MemberRoleUpdate: {
      if (!securityQuarantineRoleId) return null;
      const removedQuarantine = entry.changes.some(
        (change) =>
          change.key === "$remove" &&
          Array.isArray(change.new) &&
          change.new.some(
            (role) =>
              typeof role === "object" &&
              role !== null &&
              "id" in role &&
              role.id === securityQuarantineRoleId,
          ),
      );
      if (!removedQuarantine) return null;
      return {
        action: "quarantine-bypass",
        max: config.maxQuarantineBypass,
        response: config.responseQuarantineBypass,
      };
    }
    default:
      return null;
  }
}

const onAuditLogListener: ListenerDefinition = {
  event: "guildAuditLogEntryCreate",
  async handler(
    entry: GuildAuditLogsEntry,
    guild: Guild,
    services: ModuleServices,
  ) {
    if (!services.modules.isEnabled(guild.id, ModuleName)) return;
    const config = await readModuleConfig(
      services,
      guild.id,
      ModuleName,
      AntiNukeConfigSchema,
      ModuleName,
    );
    if (!config.enabled) return;

    const executorId = entry.executorId;
    if (!executorId) return;
    if (executorId === services.client.user?.id) return;
    if (executorId === guild.ownerId) return;

    const security = await getSecurityConfig(services, guild.id);
    const executor = await fetchMember(guild, executorId);
    if (executor) {
      if (isTrusted(executor, guild, security)) return;
      if (
        await hasPermit(services, guild, executor, "security.antinuke.bypass")
      ) {
        return;
      }
    }

    const guard = guardFor(entry, config, security.quarantineRoleId);
    if (!guard) return;

    const windowKey = securityKey(
      "antinuke",
      guild.id,
      guard.action,
      executorId,
    );
    const count = await incrementWindow(
      services,
      windowKey,
      config.windowSeconds,
    );
    if (count <= guard.max) return;

    const triggeredKey = securityKey(
      "antinuke",
      guild.id,
      guard.action,
      executorId,
      "triggered",
    );
    if (
      !(await services.helpers.cache.setNx(
        triggeredKey,
        "1",
        config.windowSeconds * 1000,
      ))
    ) {
      return;
    }

    const outcome = await applyResponse(
      services,
      guild,
      security,
      executorId,
      guard.response,
      `Anti-nuke: ${guard.action} threshold exceeded`,
    );
    if (outcome === "failed") {
      await deleteStored(services, triggeredKey).catch(() => undefined);
    }

    await setStoredJson(
      services,
      securityKey("recovery", guild.id),
      { reason: "nuke", at: Date.now() },
      config.windowSeconds * 10,
    );

    services.observability?.logger?.warn?.("anti-nuke threshold exceeded", {
      guildId: guild.id,
      executorId,
      action: guard.action,
      count,
      outcome,
    });

    await sendSecurityLog(
      services,
      guild.id,
      securityCard("☢️ Anti-Nuke Triggered", [
        `**Executor**\n<@${executorId}> (\`${executorId}\`)`,
        `**Action**\n${guard.action}`,
        `**Count**\n${count} in ${config.windowSeconds}s`,
        `**Response**\n${outcome}`,
      ]),
    );
  },
};

const antinukeCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("antinuke")
    .setDescription("Show anti-nuke thresholds and status"),
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const guildId = await requireGuildId(
      interaction,
      "Anti-nuke status is per server.",
    );
    if (!guildId) return;
    const config = await readModuleConfig(
      services,
      guildId,
      ModuleName,
      AntiNukeConfigSchema,
      ModuleName,
    );
    const security = await getSecurityConfig(services, guildId);
    await interaction.reply(
      ephemeralCard(
        makeInfoCard("☢️ Anti-Nuke", [
          `**Status**\n${config.enabled ? "Enabled" : "Disabled"}`,
          `**Window**\n${config.windowSeconds}s`,
          `**Bans**\n${config.maxBans} → ${config.responseBans}`,
          `**Kicks**\n${config.maxKicks} → ${config.responseKicks}`,
          `**Channel deletes**\n${config.maxChannelDeletes} → ${config.responseChannelDeletes}`,
          `**Role deletes**\n${config.maxRoleDeletes} → ${config.responseRoleDeletes}`,
          `**Webhook creates**\n${config.maxWebhookCreates} → ${config.responseWebhookCreates}`,
          `**Vanity changes**\n${config.maxVanityChanges} → ${config.responseVanity}`,
          `**Permission grants**\n${config.maxPermissionGrants} → ${config.responsePermissionGrant}`,
          `**Quarantine bypass**\n${config.maxQuarantineBypass} → ${config.responseQuarantineBypass}`,
          `**Quarantine role**\n${security.quarantineRoleId ? `<@&${security.quarantineRoleId}>` : "Not configured"}`,
        ]),
      ),
    );
  },
};

const antiNukeModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Anti-Nuke",
  emoji: "☢️",
  description:
    "Anti-nuke detection with sliding windows, quarantine/ban responses, and trusted role exemptions",
  version: "2.0.0",
  config: AntiNukeConfigSchema,
  commands: [antinukeCommand],
  listeners: [onAuditLogListener],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default antiNukeModule;
