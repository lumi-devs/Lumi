import {
  type CommandDefinition,
  defineModule,
  errorMessage,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  mapWithConcurrency,
  type TaskDefinition,
  withKeyLock,
  withTryKeyLock,
} from "@lumi/module-kit";
import {
  hasPermitAccess,
  permitActorFromInteraction,
} from "@lumi/permits";
import {
  type CardReply,
  confirmCard,
  ephemeralCard,
  formatTimestamp,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
  settingsCard,
} from "@lumi/ui";
import {
  type ButtonInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import {
  type BackupRecord,
  latestBackup,
  restoreBackup,
} from "../../shared/backup-store/index.js";
import { requireGuildId } from "../../shared/guards.js";
import {
  deleteStored,
  getStoredJson,
  readModuleConfig,
  securityCard,
  securityKey,
  sendSecurityLog,
} from "../../shared/security.js";

const ModuleName = "autorecovery";
const ConfirmPrefix = "lumi:recovery";

const AutoRecoveryConfigSchema = z.object({
  triggerOnPanic: z.boolean().default(true),
  triggerOnNuke: z.boolean().default(false),
});

type AutoRecoveryConfig = z.infer<typeof AutoRecoveryConfigSchema>;

interface RecoveryFlag {
  reason: "panic" | "nuke";
  at: number;
}

interface RestoredOutcome {
  readonly kind: "restored" | "aborted";
  readonly backupId: string;
  readonly roles: number;
  readonly channels: number;
  readonly warnings: string[];
}

type RecoveryOutcome =
  | RestoredOutcome
  | { readonly kind: "busy" }
  | { readonly kind: "server" }
  | { readonly kind: "no-backup" };

function recoveryKey(guildId: string): string {
  return securityKey("recovery", guildId);
}

function allowed(config: AutoRecoveryConfig, reason: string): boolean {
  if (reason === "panic") return config.triggerOnPanic;
  if (reason === "nuke") return config.triggerOnNuke;
  return false;
}

function outcomeCard(outcome: RecoveryOutcome): CardReply {
  if (outcome.kind === "busy") {
    return makeWarningCard("Another restore is running", [
      {
        label: "Next",
        value: "Wait for it to finish, then run recovery again.",
      },
    ]);
  }
  if (outcome.kind === "server") {
    return makeErrorCard("Server unavailable", [
      { label: "Why", value: "I cannot see this server right now." },
      { label: "Next", value: "Try again in a moment." },
    ]);
  }
  if (outcome.kind === "no-backup") {
    return makeErrorCard("No backup to restore", [
      { label: "Why", value: "This server has no stored snapshot." },
      { label: "Next", value: "Run `/backup create` first." },
    ]);
  }

  const sections = [
    {
      label: "Backup",
      rows: [{ label: "ID", value: `\`${outcome.backupId}\`` }],
    },
    {
      label: "Applied",
      rows: [
        { label: "Roles", value: `${outcome.roles} restored` },
        { label: "Channels", value: `${outcome.channels} restored` },
      ],
    },
    ...(outcome.warnings.length > 0
      ? [
          {
            label: "Warnings",
            rows: [
              ...outcome.warnings.slice(0, 4),
              ...(outcome.warnings.length > 4
                ? [`-# ${outcome.warnings.length - 4} more warnings.`]
                : []),
            ],
          },
        ]
      : []),
  ];

  if (outcome.kind === "aborted") {
    return makeErrorCard("Recovery stopped", sections);
  }
  return outcome.warnings.length > 0
    ? makeWarningCard("Recovery finished with warnings", sections)
    : makeSuccessCard("Recovery finished", sections);
}

async function recover(
  services: ModuleServices,
  guildId: string,
): Promise<RecoveryOutcome> {
  let acquired = false;
  const locked = await withKeyLock(
    services,
    securityKey("backups", "restore-lock", guildId),
    async (): Promise<RecoveryOutcome> => {
      acquired = true;
      const guild = services.client.guilds.cache.get(guildId);
      if (!guild) return { kind: "server" };
      const latest = await latestBackup(services, guildId);
      if (!latest) return { kind: "no-backup" };
      const result = await restoreBackup(services, guild, latest.data);
      return {
        kind: result.aborted ? "aborted" : "restored",
        backupId: latest.id,
        roles: result.rolesCreated + result.rolesUpdated,
        channels: result.channelsCreated + result.channelsUpdated,
        warnings: result.warnings,
      };
    },
    { lockTtlMs: 60_000, deadlineMs: 5_000 },
  ).catch((error) => {
    if (acquired) throw error;
    return null;
  });
  if (!locked) return { kind: "busy" };
  return locked;
}

function latestLabel(backup: BackupRecord | null): string {
  return backup
    ? `${formatTimestamp(backup.createdAt, "R")} · \`${backup.id}\``
    : "None · create one with `/backup create`";
}

const recoveryTask: TaskDefinition = {
  name: "autorecovery",
  cron: "*/1 * * * *",
  async handler(services) {
    await mapWithConcurrency(
      [...services.client.guilds.cache.values()],
      5,
      async (guild) => {
        try {
          if (!services.modules.isEnabled(guild.id, ModuleName)) return;
          const read = await readModuleConfig(
            services,
            guild.id,
            ModuleName,
            AutoRecoveryConfigSchema,
            ModuleName,
          );
          if (!read.ok) return;
          const config = read.config;

          await withTryKeyLock(
            services,
            securityKey("recovery", "task-lock", guild.id),
            90_000,
            async () => {
              const flag = await getStoredJson<RecoveryFlag>(
                services,
                recoveryKey(guild.id),
              );
              if (!flag) return;
              if (!allowed(config, flag.reason)) {
                await deleteStored(services, recoveryKey(guild.id));
                return;
              }

              const outcome = await recover(services, guild.id);
              if (
                outcome.kind === "restored" ||
                outcome.kind === "aborted" ||
                outcome.kind === "no-backup"
              ) {
                await deleteStored(services, recoveryKey(guild.id));
              }
              await sendSecurityLog(
                services,
                guild.id,
                securityCard(
                  outcome.kind === "restored"
                    ? "Auto recovery finished"
                    : "Auto recovery did not finish",
                  [
                    {
                      label: "Trigger",
                      rows: [
                        {
                          label: "Cause",
                          value:
                            flag.reason === "panic"
                              ? "Panic mode"
                              : "Anti-nuke quarantine or ban",
                        },
                        {
                          label: "Detected",
                          value: formatTimestamp(new Date(flag.at), "R"),
                        },
                      ],
                    },
                    ...(outcome.kind === "restored" ||
                    outcome.kind === "aborted"
                      ? [
                          {
                            label: "Restore",
                            rows: [
                              {
                                label: "Backup",
                                value: `\`${outcome.backupId}\``,
                              },
                              {
                                label: "Roles",
                                value: `${outcome.roles} restored`,
                              },
                              {
                                label: "Channels",
                                value: `${outcome.channels} restored`,
                              },
                              {
                                label: "Warnings",
                                value:
                                  outcome.warnings.length === 0
                                    ? "None"
                                    : `${outcome.warnings.length} · ${outcome.warnings.slice(0, 2).join("; ")}`,
                              },
                            ],
                          },
                        ]
                      : [
                          {
                            label: "Restore",
                            rows: [
                              {
                                label: "Result",
                                value:
                                  outcome.kind === "no-backup"
                                    ? "No backup available"
                                    : outcome.kind === "busy"
                                      ? "Another restore was already running"
                                      : "Server unavailable",
                              },
                            ],
                          },
                        ]),
                  ],
                  {
                    accent:
                      outcome.kind === "restored"
                        ? outcome.warnings.length > 0
                          ? "warning"
                          : "success"
                        : "danger",
                  },
                ),
              );
              services.observability?.logger?.info?.("auto recovery finished", {
                guildId: guild.id,
                reason: flag.reason,
                ok: outcome.kind === "restored",
              });
            },
          );
        } catch (error) {
          services.observability?.logger?.warn?.(
            "auto recovery task failed for guild",
            { guildId: guild.id, error: errorMessage(error) },
          );
        }
      },
    );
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
  guildOnly: true,
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const guildId = await requireGuildId(
      interaction,
      "Auto recovery runs per server.",
    );
    if (!guildId) return;
    const read = await readModuleConfig(
      services,
      guildId,
      ModuleName,
      AutoRecoveryConfigSchema,
      ModuleName,
    );
    if (!read.ok) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Auto recovery unavailable", [
            {
              label: "Why",
              value: "I could not read this server's auto recovery settings.",
            },
            { label: "Next", value: "Try again, then check `/lumi`." },
          ]),
        ),
      );
      return;
    }
    const config = read.config;
    const sub = interaction.options.getSubcommand();

    if (sub === "status") {
      const flag = await getStoredJson<RecoveryFlag>(
        services,
        recoveryKey(guildId),
      );
      const latest = await latestBackup(services, guildId);
      const enabled = services.modules.isEnabled(guildId, ModuleName);
      await interaction.reply(
        ephemeralCard(
          settingsCard(
            "Auto recovery",
            "Restores the newest snapshot after a lockdown or a nuke · settings in `/lumi`",
            [
              {
                label: "Triggers",
                rows: [
                  {
                    label: "After panic mode",
                    value: config.triggerOnPanic ? "Restore" : "Do nothing",
                  },
                  {
                    label: "After a nuke",
                    value: config.triggerOnNuke ? "Restore" : "Do nothing",
                  },
                  {
                    label: "Pending",
                    value: flag
                      ? `${flag.reason === "panic" ? "Panic mode" : "Nuke"} · ${formatTimestamp(new Date(flag.at), "R")}`
                      : "None",
                  },
                ],
              },
              {
                label: "Source",
                rows: [
                  { label: "Newest backup", value: latestLabel(latest) },
                  {
                    label: "On failure",
                    value: "The pending trigger is cleared and logged",
                  },
                ],
              },
            ],
            [],
            {
              accent: flag ? "warning" : "info",
              statusBadge: {
                status: enabled ? "online" : "paused",
                label: enabled ? "Active" : "Off",
              },
              thumbnailUrl:
                interaction.guild?.iconURL({ size: 256 }) ?? undefined,
              footer: latest
                ? undefined
                : "Nothing can be recovered until a backup exists.",
            },
          ),
        ),
      );
      return;
    }

    const confirmed = interaction.options.getBoolean("confirm", true);
    if (!confirmed) {
      const latest = await latestBackup(services, guildId);
      await interaction.reply(
        ephemeralCard(
          confirmCard(
            "Restore the newest backup?",
            [
              {
                label: "This will",
                rows: [
                  { label: "Backup", value: latestLabel(latest) },
                  {
                    label: "Effect",
                    value:
                      "Roles and channels are created or updated in place. Nothing is deleted.",
                  },
                ],
              },
              {
                rows: ["-# Keep `confirm: true` next time to skip this step."],
              },
            ],
            {
              confirmId: `${ConfirmPrefix}:confirm:${guildId}:${interaction.user.id}`,
              cancelId: `${ConfirmPrefix}:cancel:${guildId}:${interaction.user.id}`,
              danger: true,
              confirmLabel: "Restore now",
              cancelLabel: "Cancel",
            },
          ),
        ),
      );
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const outcome = await recover(services, guildId);
    await interaction.editReply(ephemeralCard(outcomeCard(outcome)));
  },
};

const confirmListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: ButtonInteraction, services: ModuleServices) {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith(`${ConfirmPrefix}:`)) return;
    const [, , action, guildId, userId] = interaction.customId.split(":");
    if (!action || !guildId || !userId) return;
    if (interaction.user.id !== userId) {
      await interaction.reply(
        ephemeralCard(
          makeWarningCard("Not your confirmation", [
            {
              label: "Next",
              value: "Run `/recovery run confirm:false` to get your own prompt.",
            },
          ]),
        ),
      );
      return;
    }

    if (action !== "confirm") {
      await interaction.update(
        ephemeralCard(
          makeWarningCard("Recovery cancelled", [
            { label: "Effect", value: "Nothing was restored." },
          ]),
        ),
      );
      return;
    }

    if (!services.modules.isEnabled(guildId, ModuleName)) {
      await interaction.update(
        ephemeralCard(
          makeWarningCard("Auto recovery is off", [
            { label: "Why", value: "This module is disabled on this server." },
          ]),
        ),
      );
      return;
    }

    const guild = interaction.guild ?? services.client.guilds.cache.get(guildId);
    if (!guild) {
      await interaction.update(ephemeralCard(outcomeCard({ kind: "server" })));
      return;
    }
    const member = await guild.members
      .fetch(interaction.user.id)
      .catch(() => null);
    const permitted =
      member !== null &&
      (await hasPermitAccess(
        services,
        permitActorFromInteraction({
          guildId,
          guild,
          channelId: interaction.channelId,
          user: interaction.user,
          member,
        }),
        "admin.config",
        { memberPermissions: member.permissions },
      ));
    if (!permitted) {
      await interaction.update(
        ephemeralCard(
          makeErrorCard("You cannot restore backups", [
            {
              label: "Why",
              value: "You no longer hold the `admin.config` permit.",
            },
            { label: "Next", value: "Ask an admin to run it for you." },
          ]),
        ),
      );
      return;
    }

    await interaction.deferUpdate();
    const outcome = await recover(services, guildId);
    await interaction.editReply(ephemeralCard(outcomeCard(outcome)));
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
  listeners: [confirmListener],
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
