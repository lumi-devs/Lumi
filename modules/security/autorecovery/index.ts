import { errorMessage } from "@lumi/foundation";
import {
  type CommandDefinition,
  defineModule,
  type ModuleDefinition,
  type ModuleServices,
  type TaskDefinition,
} from "@lumi/module-kit";
import {
  ephemeralCard,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import { MessageFlags, SlashCommandBuilder } from "discord.js";
import { z } from "zod";
import {
  latestBackup,
  restoreBackup,
} from "../../shared/backup-store/index.js";
import { requireGuildId } from "../../shared/guards.js";
import { tryWithLock } from "../../shared/lock.js";
import {
  deleteStored,
  getStoredJson,
  readModuleConfig,
  securityCard,
  securityKey,
  sendSecurityLog,
} from "../../shared/security.js";

const ModuleName = "autorecovery";

const AutoRecoveryConfigSchema = z.object({
  enabled: z.boolean().default(false),
  triggerOnPanic: z.boolean().default(true),
  triggerOnNuke: z.boolean().default(false),
});

type AutoRecoveryConfig = z.infer<typeof AutoRecoveryConfigSchema>;

interface RecoveryFlag {
  reason: "panic" | "nuke";
  at: number;
}

function recoveryKey(guildId: string): string {
  return securityKey("recovery", guildId);
}

function allowed(config: AutoRecoveryConfig, reason: string): boolean {
  if (reason === "panic") return config.triggerOnPanic;
  if (reason === "nuke") return config.triggerOnNuke;
  return false;
}

async function recover(
  services: ModuleServices,
  guildId: string,
): Promise<{ ok: boolean; message: string }> {
  const locked = await tryWithLock(
    services,
    securityKey("backups", "restore-lock", guildId),
    60_000,
    async () => {
      const guild = services.client.guilds.cache.get(guildId);
      if (!guild) return { ok: false, message: "Server unavailable." };
      const latest = await latestBackup(services, guildId);
      if (!latest) {
        return {
          ok: false,
          message: "No backup is available to restore.",
        };
      }
      const result = await restoreBackup(services, guild, latest.data);
      const summary = `Restored ${result.rolesCreated + result.rolesUpdated} roles and ${result.channelsCreated + result.channelsUpdated} channels from \`${latest.id}\`.`;
      if (result.warnings.length === 0) {
        return { ok: true, message: summary };
      }
      return {
        ok: true,
        message: `${summary} ${result.warnings.length} warning(s): ${result.warnings.slice(0, 3).join("; ")}`,
      };
    },
    5_000,
  );
  if (!locked.ok) {
    return {
      ok: false,
      message: "Another restore is already in progress for this server.",
    };
  }
  return locked.value;
}

const recoveryTask: TaskDefinition = {
  name: "autorecovery",
  cron: "*/1 * * * *",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      try {
        if (!services.modules.isEnabled(guild.id, ModuleName)) continue;
        const config = await readModuleConfig(
          services,
          guild.id,
          ModuleName,
          AutoRecoveryConfigSchema,
          ModuleName,
        );
        if (!config.enabled) continue;

        const flag = await getStoredJson<RecoveryFlag>(
          services,
          recoveryKey(guild.id),
        );
        if (!flag) continue;
        if (!allowed(config, flag.reason)) {
          await deleteStored(services, recoveryKey(guild.id));
          continue;
        }

        const result = await recover(services, guild.id);
        await deleteStored(services, recoveryKey(guild.id));
        await sendSecurityLog(
          services,
          guild.id,
          securityCard(
            result.ok
              ? "♻️ Auto Recovery Complete"
              : "♻️ Auto Recovery Failed",
            [`**Trigger**\n${flag.reason}`, `**Result**\n${result.message}`],
          ),
        );
        services.observability?.logger?.info?.("auto recovery finished", {
          guildId: guild.id,
          reason: flag.reason,
          ok: result.ok,
        });
      } catch (error) {
        services.observability?.logger?.warn?.(
          "auto recovery task failed for guild",
          { guildId: guild.id, error: errorMessage(error) },
        );
      }
    }
  },
};

const recoveryCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("recovery")
    .setDescription("Inspect or run automatic recovery")
    .addSubcommand((sub) =>
      sub.setName("status").setDescription("Show auto recovery status"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("run")
        .setDescription("Restore the latest backup now")
        .addBooleanOption((option) =>
          option
            .setName("confirm")
            .setDescription("Confirm the restore")
            .setRequired(true),
        ),
    ),
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const guildId = await requireGuildId(
      interaction,
      "Auto recovery runs per server.",
    );
    if (!guildId) return;
    const config = await readModuleConfig(
      services,
      guildId,
      ModuleName,
      AutoRecoveryConfigSchema,
      ModuleName,
    );
    const sub = interaction.options.getSubcommand();

    if (sub === "status") {
      const flag = await getStoredJson<RecoveryFlag>(
        services,
        recoveryKey(guildId),
      );
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("♻️ Auto Recovery", [
            `**Status**\n${config.enabled ? "Enabled" : "Disabled"}`,
            `**On panic**\n${config.triggerOnPanic ? "Restore" : "Ignore"}`,
            `**On nuke**\n${config.triggerOnNuke ? "Restore" : "Ignore"}`,
            `**Pending trigger**\n${flag ? `${flag.reason} (<t:${Math.floor(flag.at / 1000)}:R>)` : "None"}`,
          ]),
        ),
      );
      return;
    }

    const confirmed = interaction.options.getBoolean("confirm", true);
    if (!confirmed) {
      await interaction.reply(
        ephemeralCard(
          makeWarningCard(
            "Recovery Cancelled",
            "Run the command again with `confirm: true` to restore the latest backup.",
          ),
        ),
      );
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await recover(services, guildId);
    await interaction.editReply(
      ephemeralCard(
        result.ok
          ? makeSuccessCard("Recovery Complete", result.message)
          : makeErrorCard("Recovery Failed", result.message),
      ),
    );
  },
};

const autoRecoveryModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Auto Recovery",
  emoji: "♻️",
  description: "Automatic server restore from latest backup on panic/nuke",
  version: "2.0.0",
  config: AutoRecoveryConfigSchema,
  commands: [recoveryCommand],
  listeners: [],
  tasks: [recoveryTask],
  async onLoad(services) {
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default autoRecoveryModule;
