import { errorMessage } from "@lumi/foundation";
import {
  type CommandDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { ephemeralCard, makeInfoCard, makeSuccessCard } from "@lumi/ui";
import {
  AuditLogEvent,
  type Guild,
  type GuildAuditLogsEntry,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import { requireGuildId } from "../../shared/guards.js";
import { botMember } from "../../shared/roles.js";
import {
  deleteStored,
  fetchMember,
  getStoredJson,
  incrementWindow,
  isTrusted,
  readModuleConfig,
  securityCard,
  securityKey,
  sendSecurityLog,
  setStoredJson,
} from "../../shared/security.js";
import { getSecurityConfig } from "../core/config.js";

const ModuleName = "betrayal";

const BetrayalConfigSchema = z.object({
  enabled: z.boolean().default(false),
  defaultMinuteLimit: z.number().int().min(1).max(100).default(8),
  defaultHourLimit: z.number().int().min(1).max(1000).default(40),
  actions: z
    .record(
      z.string(),
      z.object({
        minuteLimit: z.number().int().min(1).max(100).optional(),
        hourLimit: z.number().int().min(1).max(1000).optional(),
      }),
    )
    .default({}),
});

type BetrayalConfig = z.infer<typeof BetrayalConfigSchema>;

interface BetrayerState {
  action: string;
  minuteCount: number;
  hourCount: number;
  at: number;
}

const ActionNames: Partial<Record<AuditLogEvent, string>> = {
  [AuditLogEvent.MemberBanAdd]: "ban",
  [AuditLogEvent.MemberKick]: "kick",
  [AuditLogEvent.ChannelDelete]: "channel-delete",
  [AuditLogEvent.RoleDelete]: "role-delete",
  [AuditLogEvent.WebhookCreate]: "webhook-create",
};

function betrayerKey(guildId: string, userId: string): string {
  return securityKey("betrayal", guildId, userId);
}

function betrayerTriggeredKey(guildId: string, userId: string): string {
  return securityKey("betrayal", "triggered", guildId, userId);
}

function betrayerSetKey(guildId: string): string {
  return securityKey("betrayal", "set", guildId);
}

function limits(config: BetrayalConfig, action: string) {
  const override = config.actions[action];
  return {
    minute: override?.minuteLimit ?? config.defaultMinuteLimit,
    hour: override?.hourLimit ?? config.defaultHourLimit,
  };
}

const onAuditLogListener: ListenerDefinition = {
  event: "guildAuditLogEntryCreate",
  async handler(
    entry: GuildAuditLogsEntry,
    guild: Guild,
    services: ModuleServices,
  ) {
    if (!services.modules.isEnabled(guild.id, ModuleName)) return;
    const action = ActionNames[entry.action];
    if (!action) return;
    const executorId = entry.executorId;
    if (!executorId || executorId === guild.ownerId) return;
    if (executorId === services.client.user?.id) return;

    const config = await readModuleConfig(
      services,
      guild.id,
      ModuleName,
      BetrayalConfigSchema,
      ModuleName,
    );
    if (!config.enabled) return;

    const security = await getSecurityConfig(services, guild.id);
    const member = await fetchMember(guild, executorId);
    if (!member) return;
    if (!isTrusted(member, guild, security)) return;
    if (await getStoredJson(services, betrayerKey(guild.id, executorId))) {
      return;
    }

    const minuteCount = await incrementWindow(
      services,
      securityKey("betrayal", "minute", guild.id, executorId, action),
      60,
    );
    const hourCount = await incrementWindow(
      services,
      securityKey("betrayal", "hour", guild.id, executorId, action),
      3600,
    );
    const limit = limits(config, action);
    if (minuteCount <= limit.minute && hourCount <= limit.hour) return;

    const acquired = await services.helpers.cache.setNx(
      betrayerTriggeredKey(guild.id, executorId),
      "1",
      3600 * 1000,
    );
    if (!acquired) return;

    const state: BetrayerState = {
      action,
      minuteCount,
      hourCount,
      at: Date.now(),
    };
    await setStoredJson(
      services,
      betrayerKey(guild.id, executorId),
      state,
      3600,
    );
    await services.helpers.cache.sAdd(betrayerSetKey(guild.id), executorId);

    const trustedRoles = security.trustedRoleIds.filter((roleId) =>
      member.roles.cache.has(roleId),
    );
    const me = await botMember(guild);
    const canManageRoles =
      me?.permissions.has(PermissionFlagsBits.ManageRoles) ?? false;
    const revocable = canManageRoles
      ? trustedRoles.filter((roleId) => guild.roles.cache.get(roleId)?.editable)
      : [];
    const unrevocable = trustedRoles.filter(
      (roleId) => !revocable.includes(roleId),
    );

    let revoked: string[] = [];
    let failedRevocation: string[] = [...unrevocable];
    if (revocable.length > 0) {
      const removed = await member.roles
        .remove(revocable, "Betrayal guard: immunity revoked")
        .then(() => true)
        .catch((error: unknown) => {
          services.observability?.logger?.warn?.(
            "betrayal role revocation failed",
            {
              guildId: guild.id,
              userId: executorId,
              error: errorMessage(error),
            },
          );
          return false;
        });
      if (removed) {
        revoked = revocable;
      } else {
        failedRevocation = [...revocable, ...unrevocable];
      }
    }

    let revocationSummary = "None";
    if (revoked.length > 0 && failedRevocation.length === 0) {
      revocationSummary = revoked.map((id) => `<@&${id}>`).join(", ");
    } else if (revoked.length > 0 && failedRevocation.length > 0) {
      revocationSummary = `${revoked.map((id) => `<@&${id}>`).join(", ")} (failed: ${failedRevocation.map((id) => `<@&${id}>`).join(", ")})`;
    } else if (failedRevocation.length > 0) {
      revocationSummary = `Failed (${failedRevocation.map((id) => `<@&${id}>`).join(", ")})`;
    }

    services.observability?.logger?.warn?.("betrayal detected", {
      guildId: guild.id,
      userId: executorId,
      action,
      minuteCount,
      hourCount,
    });
    await sendSecurityLog(
      services,
      guild.id,
      securityCard("🔍 Betrayal Detected", [
        `**Member**\n<@${executorId}> (\`${executorId}\`)`,
        `**Action**\n${action}`,
        `**Velocity**\n${minuteCount}/min · ${hourCount}/hour`,
        `**Limits**\n${limit.minute}/min · ${limit.hour}/hour`,
        `**Trusted roles revoked**\n${revocationSummary}`,
      ]),
    );
  },
};

const betrayalCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("betrayal")
    .setDescription("Inspect bypass abuse monitoring")
    .addSubcommand((sub) =>
      sub.setName("status").setDescription("Show monitored betrayers"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("reset")
        .setDescription("Reset a member's betrayer status")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Member to reset")
            .setRequired(true),
        ),
    ),
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const guildId = await requireGuildId(
      interaction,
      "Betrayal guard runs per server.",
    );
    if (!guildId) return;
    const config = await readModuleConfig(
      services,
      guildId,
      ModuleName,
      BetrayalConfigSchema,
      ModuleName,
    );
    const sub = interaction.options.getSubcommand();

    if (sub === "reset") {
      const user = interaction.options.getUser("user", true);
      await deleteStored(services, betrayerKey(guildId, user.id));
      await deleteStored(services, betrayerTriggeredKey(guildId, user.id));
      for (const action of Object.values(ActionNames)) {
        if (!action) continue;
        await deleteStored(
          services,
          securityKey("betrayal", "minute", guildId, user.id, action),
        );
        await deleteStored(
          services,
          securityKey("betrayal", "hour", guildId, user.id, action),
        );
      }
      await services.helpers.cache.sRem(betrayerSetKey(guildId), user.id);
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard(
            "Betrayer Reset",
            `Cleared betrayer status for <@${user.id}>.`,
          ),
        ),
      );
      return;
    }

    const rawIds: string[] = await services.helpers.cache.sMembers(
      betrayerSetKey(guildId),
    );
    const activeIds: string[] = [];
    const staleIds: string[] = [];
    for (const id of rawIds) {
      const state = await getStoredJson<BetrayerState>(
        services,
        betrayerKey(guildId, id),
      );
      if (state) {
        activeIds.push(id);
      } else {
        staleIds.push(id);
      }
    }
    if (staleIds.length > 0) {
      await services.helpers.cache
        .sRem(betrayerSetKey(guildId), staleIds)
        .catch(() => undefined);
    }
    await interaction.reply(
      ephemeralCard(
        makeInfoCard("🔍 Betrayal Guard", [
          `**Status**\n${config.enabled ? "Enabled" : "Disabled"}`,
          `**Default limits**\n${config.defaultMinuteLimit}/min · ${config.defaultHourLimit}/hour`,
          `**Flagged members**\n${activeIds.length === 0 ? "None" : activeIds.map((id) => `<@${id}>`).join(", ")}`,
        ]),
      ),
    );
  },
};

const betrayalModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Betrayal Guard",
  emoji: "🔍",
  description:
    "Velocity monitoring of whitelisted users with automatic immunity revocation",
  version: "2.0.0",
  config: BetrayalConfigSchema,
  commands: [betrayalCommand],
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

export default betrayalModule;
