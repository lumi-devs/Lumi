import {
  type CommandDefinition,
  type Disposer,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { hasPermitAccess, roleIdsFrom } from "@lumi/permits";
import { ephemeralCard, makeErrorCard, settingsCard } from "@lumi/ui";
import {
  AuditLogEvent,
  type Guild,
  type GuildAuditLogsEntry,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import { requireGuildId } from "../../shared/guards.js";
import { fetchMember } from "../../shared/roles.js";
import {
  applyResponse,
  claimTrigger,
  deleteStored,
  incrementWindow,
  isTrusted,
  LockdownCapability,
  type LockdownCapabilityApi,
  readModuleConfig,
  reportSecurityDegradation,
  type SecurityResponse,
  securityCard,
  securityCounterStoreHealthy,
  securityKey,
  sendSecurityLog,
  setStoredJson,
} from "../../shared/security.js";
import { getSecurityConfig } from "../../shared/security-config.js";
import {
  counterStoreLabel,
  responseLabel,
  thresholdLabel,
} from "../../shared/security-ui.js";
import { countLabel, windowLabel } from "../../shared/ui-text.js";

const ModuleName = "antinuke";

const ResponseSchema = z.enum(["log", "quarantine", "ban", "revoke-trust"]);

export const AntiNukeConfigSchema = z.object({
  windowSeconds: z.number().int().min(10).max(600).default(60),
  maxBans: z.number().int().min(1).max(50).default(5),
  responseBans: ResponseSchema.default("quarantine"),
  maxKicks: z.number().int().min(1).max(50).default(5),
  responseKicks: ResponseSchema.default("quarantine"),
  maxChannelDeletes: z.number().int().min(1).max(50).default(3),
  responseChannelDeletes: ResponseSchema.default("quarantine"),
  maxRoleDeletes: z.number().int().min(1).max(50).default(3),
  responseRoleDeletes: ResponseSchema.default("quarantine"),
  maxWebhookCreates: z.number().int().min(1).max(50).default(3),
  responseWebhookCreates: ResponseSchema.default("quarantine"),
  maxVanityChanges: z.number().int().min(1).max(10).default(1),
  responseVanity: ResponseSchema.default("quarantine"),
  maxPermissionGrants: z.number().int().min(1).max(10).default(1),
  responsePermissionGrant: ResponseSchema.default("log"),
  maxQuarantineBypass: z.number().int().min(1).max(10).default(1),
  responseQuarantineBypass: ResponseSchema.default("quarantine"),
  maxTotal: z.number().int().min(1).max(100).default(5),
  responseTotal: ResponseSchema.default("quarantine"),
  betrayalGuardEnabled: z.boolean().default(true),
  trustedMaxPerMinute: z.number().int().min(0).max(200).default(8),
  trustedMaxPerHour: z.number().int().min(0).max(2000).default(40),
  responseTrustedAbuse: ResponseSchema.default("revoke-trust"),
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

export function trustedVelocityBreach(
  config: Pick<AntiNukeConfig, "trustedMaxPerMinute" | "trustedMaxPerHour">,
  minuteCount: number,
  hourCount: number,
): { action: "trusted-minute" | "trusted-hour"; max: number } | null {
  if (
    config.trustedMaxPerMinute > 0 &&
    minuteCount > config.trustedMaxPerMinute
  ) {
    return { action: "trusted-minute", max: config.trustedMaxPerMinute };
  }
  if (config.trustedMaxPerHour > 0 && hourCount > config.trustedMaxPerHour) {
    return { action: "trusted-hour", max: config.trustedMaxPerHour };
  }
  return null;
}

interface Guard {
  action: string;
  max: number;
  response: SecurityResponse;
}

function resolveGuard(
  entry: GuildAuditLogsEntry,
  config: AntiNukeConfig,
  guildId: string,
  quarantineRoleId: string | null,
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
      if (entry.targetId !== guildId) return null;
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
      if (!quarantineRoleId) return null;
      const removedQuarantine = entry.changes.some(
        (change) =>
          change.key === "$remove" &&
          Array.isArray(change.new) &&
          change.new.some(
            (role) =>
              typeof role === "object" &&
              role !== null &&
              "id" in role &&
              role.id === quarantineRoleId,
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

async function engageLockdown(
  services: ModuleServices,
  guildId: string,
  reason: string,
): Promise<void> {
  const lockdown =
    services.capabilities?.get<LockdownCapabilityApi>(LockdownCapability);
  if (!lockdown) return;
  await lockdown.engage(guildId, reason).catch((error: unknown) => {
    services.observability?.logger?.warn?.("anti-nuke lockdown failed", {
      guildId,
      error,
    });
  });
}

const onAuditLogListener: ListenerDefinition = {
  event: "guildAuditLogEntryCreate",
  async handler(
    entry: GuildAuditLogsEntry,
    guild: Guild,
    services: ModuleServices,
  ) {
    if (!services.modules.isEnabled(guild.id, ModuleName)) return;

    const result = await readModuleConfig(
      services,
      guild.id,
      ModuleName,
      AntiNukeConfigSchema,
      ModuleName,
    );
    if (!result.ok) return;
    const config = result.config;

    const preGuard = resolveGuard(entry, config, guild.id, null);
    if (!preGuard) {
      if (
        entry.action !== AuditLogEvent.MemberRoleUpdate ||
        !entry.changes.some((change) => change.key === "$remove")
      ) {
        return;
      }
    }

    const security = await getSecurityConfig(services, guild.id);
    if (!security) return;

    const guard =
      entry.action === AuditLogEvent.MemberRoleUpdate
        ? resolveGuard(entry, config, guild.id, security.quarantineRoleId)
        : preGuard;
    if (!guard) return;

    const executorId = entry.executorId;
    if (!executorId) return;
    if (executorId === services.client.user?.id) return;
    if (executorId === guild.ownerId) return;

    const executor = await fetchMember(guild, executorId);
    const trusted = executor ? isTrusted(executor, guild, security) : false;
    if (!trusted && executor) {
      const bypass = await hasPermitAccess(
        services,
        {
          guildId: guild.id,
          userId: executor.id,
          roleIds: roleIdsFrom(executor, guild.id),
          guildOwnerId: guild.ownerId,
        },
        "security.antinuke.bypass",
        { memberPermissions: executor.permissions },
      );
      if (bypass) return;
    }

    if (!securityCounterStoreHealthy(services)) {
      await reportSecurityDegradation(services, guild.id, ModuleName);
      return;
    }

    const totalCount = await incrementWindow(
      services,
      securityKey("antinuke", "total", guild.id, executorId),
      config.windowSeconds,
    );

    let count = totalCount;
    let triggered: Guard | null =
      totalCount > config.maxTotal
        ? {
            action: "total",
            max: config.maxTotal,
            response: trusted
              ? config.responseTrustedAbuse
              : config.responseTotal,
          }
        : null;

    if (!triggered && !trusted) {
      count = await incrementWindow(
        services,
        securityKey("antinuke", guard.action, guild.id, executorId),
        config.windowSeconds,
      );
      if (count > guard.max) triggered = guard;
    } else if (!triggered && trusted && config.betrayalGuardEnabled) {
      // Betrayal Guard: track trusted-role velocity per action type over 1m and 1h windows.
      const minuteCount = await incrementWindow(
        services,
        securityKey(
          "antinuke",
          "betrayal-minute",
          guard.action,
          guild.id,
          executorId,
        ),
        60,
      );
      const hourCount = await incrementWindow(
        services,
        securityKey(
          "antinuke",
          "betrayal-hour",
          guard.action,
          guild.id,
          executorId,
        ),
        3600,
      );
      const breach = trustedVelocityBreach(config, minuteCount, hourCount);
      if (breach) {
        count = breach.action === "trusted-minute" ? minuteCount : hourCount;
        triggered = {
          action: `${guard.action}:${breach.action}`,
          max: breach.max,
          response: config.responseTrustedAbuse,
        };
      }
    }
    if (!triggered) return;

    const triggeredKey = securityKey(
      "antinuke",
      triggered.action,
      guild.id,
      executorId,
      "triggered",
    );
    if (!(await claimTrigger(services, triggeredKey, config.windowSeconds))) {
      return;
    }

    const reason = `Anti-nuke: ${triggered.action} threshold exceeded`;
    const outcome = await applyResponse(
      services,
      guild,
      security,
      executorId,
      triggered.response,
      reason,
    );
    if (outcome === "failed") {
      await deleteStored(services, triggeredKey).catch((error: unknown) => {
        services.observability?.logger?.warn?.(
          "anti-nuke failed to clear trigger key",
          { guildId: guild.id, triggeredKey, error },
        );
      });
    } else if (outcome === "banned" || outcome === "quarantined") {
      await setStoredJson(
        services,
        securityKey("recovery", guild.id),
        { reason: "nuke", at: Date.now() },
        config.windowSeconds * 10,
      );
    }

    if (
      triggered.action === "total" &&
      !trusted &&
      triggered.response !== "log" &&
      outcome !== "failed"
    ) {
      await engageLockdown(
        services,
        guild.id,
        `Anti-nuke: ${count} destructive actions in ${config.windowSeconds}s`,
      );
    }

    services.observability?.logger?.warn?.("anti-nuke threshold exceeded", {
      guildId: guild.id,
      executorId,
      action: triggered.action,
      count,
      trusted,
      outcome,
    });

    await sendSecurityLog(
      services,
      guild.id,
      securityCard(
        "Anti-nuke triggered",
        [
          {
            rows: [
              { label: "Executor", value: `<@${executorId}>` },
              {
                label: "Rule",
                value: `${triggered.action}${trusted ? " · trusted role holder" : ""}`,
              },
              {
                label: "Count",
                value: `${count} in ${windowLabel(config.windowSeconds)}`,
              },
              { label: "Response", value: outcome },
            ],
          },
        ],
        { accent: "danger", footer: `Executor ID ${executorId}` },
      ),
    );
  },
};

const antinukeCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("antinuke")
    .setDescription("Show anti-nuke thresholds and status"),
  guildOnly: true,
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const guildId = await requireGuildId(
      interaction,
      "Anti-nuke status is per server.",
    );
    if (!guildId) return;
    const result = await readModuleConfig(
      services,
      guildId,
      ModuleName,
      AntiNukeConfigSchema,
      ModuleName,
    );
    const security = await getSecurityConfig(services, guildId);
    if (!result.ok || !security) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Anti-nuke unavailable", [
            {
              label: "Why",
              value: "I could not read this server's anti-nuke settings.",
            },
            { label: "Next", value: "Try again, then check `/lumi`." },
          ]),
        ),
      );
      return;
    }
    const config = result.config;
    const enabled = services.modules.isEnabled(guildId, ModuleName);
    const healthy = securityCounterStoreHealthy(services);
    const trustedCount = security.trustedRoleIds.length;
    const velocityParts: string[] = [];
    if (config.trustedMaxPerMinute > 0) {
      velocityParts.push(`${config.trustedMaxPerMinute}/minute`);
    }
    if (config.trustedMaxPerHour > 0) {
      velocityParts.push(`${config.trustedMaxPerHour}/hour`);
    }
    const velocity = !config.betrayalGuardEnabled
      ? "Off"
      : velocityParts.length === 0
        ? "Off"
        : `${velocityParts.join(" · ")} per action → ${responseLabel(config.responseTrustedAbuse)}`;

    await interaction.reply(
      ephemeralCard(
        settingsCard(
          "Anti-nuke",
          "Per-action and total limits on destructive actions · settings in `/lumi`",
          [
            {
              label: "Watch",
              rows: [
                { label: "Window", value: windowLabel(config.windowSeconds) },
                { label: "Counter store", value: counterStoreLabel(healthy) },
                {
                  label: "Quarantine role",
                  value: security.quarantineRoleId
                    ? `<@&${security.quarantineRoleId}>`
                    : "None · quarantine responses cannot run",
                },
                {
                  label: "Trusted roles",
                  value:
                    trustedCount > 0
                      ? countLabel(trustedCount, "role")
                      : "Server owner only",
                },
              ],
            },
            {
              label: "Thresholds",
              rows: [
                {
                  label: "All destructive actions",
                  value: thresholdLabel(
                    config.maxTotal,
                    config.windowSeconds,
                    responseLabel(config.responseTotal),
                  ),
                },
                {
                  label: "Bans",
                  value: thresholdLabel(
                    config.maxBans,
                    config.windowSeconds,
                    responseLabel(config.responseBans),
                  ),
                },
                {
                  label: "Kicks",
                  value: thresholdLabel(
                    config.maxKicks,
                    config.windowSeconds,
                    responseLabel(config.responseKicks),
                  ),
                },
                {
                  label: "Channel deletes",
                  value: thresholdLabel(
                    config.maxChannelDeletes,
                    config.windowSeconds,
                    responseLabel(config.responseChannelDeletes),
                  ),
                },
                {
                  label: "Role deletes",
                  value: thresholdLabel(
                    config.maxRoleDeletes,
                    config.windowSeconds,
                    responseLabel(config.responseRoleDeletes),
                  ),
                },
              ],
            },
            {
              label: "Additional guards",
              rows: [
                {
                  label: "Webhook creates",
                  value: thresholdLabel(
                    config.maxWebhookCreates,
                    config.windowSeconds,
                    responseLabel(config.responseWebhookCreates),
                  ),
                },
                {
                  label: "Vanity URL changes",
                  value: thresholdLabel(
                    config.maxVanityChanges,
                    config.windowSeconds,
                    responseLabel(config.responseVanity),
                  ),
                },
                {
                  label: "Permission grants",
                  value: thresholdLabel(
                    config.maxPermissionGrants,
                    config.windowSeconds,
                    responseLabel(config.responsePermissionGrant),
                  ),
                },
                {
                  label: "Quarantine bypass",
                  value: thresholdLabel(
                    config.maxQuarantineBypass,
                    config.windowSeconds,
                    responseLabel(config.responseQuarantineBypass),
                  ),
                },
                { label: "Betrayal guard", value: velocity },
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
              : "Thresholds are not evaluated until the counter store returns.",
          },
        ),
      ),
    );
  },
};

const antiNukeModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Anti-Nuke",
  emoji: "☢️",
  description:
    "Anti-nuke detection with per-action and aggregate windows, quarantine/ban/trust-revocation responses, and trusted role exemptions",
  version: "2.0.0",
  config: AntiNukeConfigSchema,
  commands: [antinukeCommand],
  listeners: [onAuditLogListener],
  permitNodes: ["admin.config", "security.antinuke.bypass"],
  tasks: [],
  async onLoad(services) {
    const disposers: Disposer[] = [];
    const health = services.observability.healthMonitor;
    if (health) {
      health.register({
        name: "antinuke-counter-store",
        check: async () => {
          const healthy = securityCounterStoreHealthy(services);
          return {
            healthy,
            details: healthy
              ? "distributed counters"
              : "degraded: no distributed counter store, thresholds are not evaluated",
          };
        },
      });
      disposers.push(() => health.unregister("antinuke-counter-store"));
    }
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return disposers;
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default antiNukeModule;
