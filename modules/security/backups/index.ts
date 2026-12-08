import {
  type CommandDefinition,
  type Disposer,
  defineModule,
  errorMessage,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleRpcContext,
  type ModuleServices,
  type TaskDefinition,
  withKeyLock,
  withTryKeyLock,
} from "@lumi/module-kit";
import {
  hasPermitAccess,
  roleIdsFrom,
} from "@lumi/permits";
import {
  type CardSection,
  confirmCard,
  ephemeralCard,
  formatTimestamp,
  makeEmptyCard,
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
  type BackupChange,
  type BackupDiff,
  type BackupRecord,
  backupById,
  backupStats,
  createBackup,
  latestBackup,
  listBackups,
  previewBackupRestore,
  pruneBackups,
  restoreBackup,
} from "../../shared/backup-store/index.js";
import {
  readModuleConfig,
  securityCard,
  securityKey,
  sendSecurityLog,
} from "../../shared/security.js";
import { countLabel, durationLabel } from "../../shared/ui-text.js";
import { handleBackupDelete } from "./dashboard.js";

const ModuleName = "backups";
const ButtonPrefix = "lumi:backup";

const BackupsConfigSchema = z.object({
  intervalHours: z.number().int().min(1).max(168).default(3),
  keepCount: z.number().int().min(1).max(50).default(10),
});

function ageHours(date: Date): number {
  return (Date.now() - date.getTime()) / 3_600_000;
}

function statsLine(backup: BackupRecord): string {
  const stats = backupStats(backup.data);
  const parts = [
    `${stats.roles} roles`,
    `${stats.channels} channels`,
    `${stats.categories} categories`,
    `${stats.text} text`,
  ];
  if (stats.voice > 0) parts.push(`${stats.voice} voice`);
  if (stats.stages > 0) parts.push(`${stats.stages} stage`);
  if (stats.forums > 0) parts.push(`${stats.forums} forum`);
  if (stats.media > 0) parts.push(`${stats.media} media`);
  if (stats.announcements > 0) parts.push(`${stats.announcements} ann.`);
  parts.push(`${stats.overwrites} overwrites`);
  return parts.join(" · ");
}

const backupTask: TaskDefinition = {
  name: "scheduled-backup",
  cron: "*/1 * * * *",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      try {
        if (!services.modules.isEnabled(guild.id, ModuleName)) continue;
        const read = await readModuleConfig(
          services,
          guild.id,
          ModuleName,
          BackupsConfigSchema,
          ModuleName,
        );
        if (!read.ok) continue;
        const config = read.config;

        await withTryKeyLock(
          services,
          securityKey("backups", "backup-lock", guild.id),
          60_000,
          async () => {
            const latest = await latestBackup(services, guild.id);
            if (latest && ageHours(latest.createdAt) < config.intervalHours) {
              return;
            }

            const created = await createBackup(services, guild, "scheduled");
            if (!created) return;
            await pruneBackups(services, guild.id, config.keepCount);
            await sendSecurityLog(
              services,
              guild.id,
              securityCard(
                "Scheduled backup created",
                [
                  {
                    rows: [
                      { label: "ID", value: `\`${created.id}\`` },
                      {
                        label: "Schedule",
                        value: `Every ${durationLabel(config.intervalHours * 60)} · newest ${countLabel(config.keepCount, "backup")} kept`,
                      },
                      { label: "Contents", value: statsLine(created) },
                    ],
                  },
                ],
                { accent: "success" },
              ),
            );
          },
        );
      } catch (error) {
        services.observability?.logger?.warn?.(
          "scheduled backup failed for guild",
          { guildId: guild.id, error: errorMessage(error) },
        );
      }
    }
  },
};

async function performBackup(
  services: ModuleServices,
  guildId: string,
  reason: string,
): Promise<string | null> {
  const guild = services.client.guilds.cache.get(guildId);
  if (!guild) return null;
  const read = await readModuleConfig(
    services,
    guildId,
    ModuleName,
    BackupsConfigSchema,
    ModuleName,
  );
  if (!read.ok) return null;
  const created = await createBackup(services, guild, reason);
  if (!created) return null;
  await pruneBackups(services, guildId, read.config.keepCount);
  return created.id;
}

function diffCounts(diff: BackupDiff): {
  roleCreates: number;
  roleUpdates: number;
  channelCreates: number;
  channelUpdates: number;
} {
  const roleCreates = diff.roles.filter(
    (change) => change.action === "create",
  ).length;
  const channelCreates = diff.channels.filter(
    (change) => change.action === "create",
  ).length;
  return {
    roleCreates,
    roleUpdates: diff.roles.length - roleCreates,
    channelCreates,
    channelUpdates: diff.channels.length - channelCreates,
  };
}

function namesFor(
  changes: readonly BackupChange[],
  action: BackupChange["action"],
  limit = 8,
): string {
  return changes
    .filter((change) => change.action === action)
    .slice(0, limit)
    .map((change) => change.name)
    .join(", ");
}

function restorePreviewCard(
  backup: BackupRecord,
  diff: BackupDiff,
  userId: string,
) {
  const counts = diffCounts(diff);
  const creating = namesFor(diff.roles, "create");
  const updating = namesFor(diff.roles, "update");
  const channelCreating = namesFor(diff.channels, "create");
  const channelUpdating = namesFor(diff.channels, "update");
  const sections = [
    {
      label: "Backup",
      rows: [
        { label: "ID", value: `\`${backup.id}\`` },
        {
          label: "Created",
          value: formatTimestamp(backup.createdAt, "R"),
        },
        { label: "Contents", value: statsLine(backup) },
      ],
    },
    {
      label: "Changes",
      rows: [
        {
          label: "Roles",
          value: `${counts.roleCreates} new · ${counts.roleUpdates} updated · ${diff.unchangedRoles} unchanged`,
        },
        {
          label: "Channels",
          value: `${counts.channelCreates} new · ${counts.channelUpdates} updated · ${diff.unchangedChannels} unchanged`,
        },
        ...(creating ? [{ label: "Role creates", value: creating }] : []),
        ...(updating ? [{ label: "Role updates", value: updating }] : []),
        ...(channelCreating
          ? [{ label: "Channel creates", value: channelCreating }]
          : []),
        ...(channelUpdating
          ? [{ label: "Channel updates", value: channelUpdating }]
          : []),
      ].slice(0, 5),
    },
    ...(diff.warnings.length > 0
      ? [
          {
            label: "Warnings",
            rows: [
              ...diff.warnings.slice(0, 4),
              ...(diff.warnings.length > 4
                ? [`-# ${diff.warnings.length - 4} more warnings.`]
                : []),
            ],
          },
        ]
      : []),
  ];

  return confirmCard(
    "Restore this backup?",
    [
      ...sections,
      {
        rows: [
          {
            label: "Effect",
            value:
              "Roles and channels are created or updated in place. Nothing is deleted.",
          },
        ],
      },
    ],
    {
      confirmId: `${ButtonPrefix}:confirm:${backup.id}:${userId}`,
      cancelId: `${ButtonPrefix}:cancel:${backup.id}:${userId}`,
      danger: true,
      confirmLabel: "Restore backup",
      cancelLabel: "Cancel",
    },
  );
}

const backupCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("backup")
    .setDescription("Create, list, or restore server structure backups")
    .addSubcommand((sub) =>
      sub.setName("create").setDescription("Create a backup now"),
    )
    .addSubcommand((sub) =>
      sub.setName("list").setDescription("List recent backups"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("restore")
        .setDescription("Preview and restore a backup")
        .addStringOption((option) =>
          option
            .setName("id")
            .setDescription("Backup ID (defaults to the latest backup)")
            .setRequired(false),
        ),
    ),
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    if (!interaction.guildId) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", [
            {
              label: "Why",
              value: "Backups snapshot one server's roles and channels.",
            },
            { label: "Next", value: "Run this command inside a server." },
          ]),
        ),
      );
      return;
    }
    const guildId = interaction.guildId;
    const sub = interaction.options.getSubcommand();

    if (sub === "create") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const id = await performBackup(
        services,
        guildId,
        `manual:${interaction.user.id}`,
      );
      if (!id) {
        await interaction.editReply(
          ephemeralCard(
            makeErrorCard("Backup failed", [
              {
                label: "Why",
                value: "The snapshot could not be stored.",
              },
              {
                label: "Next",
                value: "Check database access, then run `/backup create` again.",
              },
            ]),
          ),
        );
        return;
      }
      const stored = await listBackups(services, guildId, 1);
      const config = await readModuleConfig(
        services,
        guildId,
        ModuleName,
        BackupsConfigSchema,
        ModuleName,
      );
      const latest = stored[0];
      await interaction.editReply(
        ephemeralCard(
          makeSuccessCard("Backup created", [
            { label: "ID", value: `\`${id}\`` },
            ...(latest ? [{ label: "Contents", value: statsLine(latest) }] : []),
            ...(config.ok
              ? [
                  {
                    label: "Retention",
                    value: `Newest ${countLabel(config.config.keepCount, "backup")} kept · every ${durationLabel(config.config.intervalHours * 60)}`,
                  },
                ]
              : []),
          ]),
        ),
      );
      return;
    }

    if (sub === "list") {
      const read = await readModuleConfig(
        services,
        guildId,
        ModuleName,
        BackupsConfigSchema,
        ModuleName,
      );
      const backups = await listBackups(services, guildId, 5);
      if (backups.length === 0) {
        await interaction.reply(
          ephemeralCard(
            makeEmptyCard(
              "No backups yet",
              read.ok
                ? `The first scheduled snapshot runs within ${durationLabel(read.config.intervalHours * 60)}.`
                : "Scheduled snapshots are not configured for this server.",
              "Run `/backup create` to take one now.",
            ),
          ),
        );
        return;
      }
      const latest = backups[0]!;
      await interaction.reply(
        ephemeralCard(
          settingsCard(
            "Backups",
            "Server structure snapshots you can restore or let auto recovery use",
            [
              {
                label: "Schedule",
                rows: [
                  {
                    label: "Interval",
                    value: read.ok
                      ? durationLabel(read.config.intervalHours * 60)
                      : "Unavailable · check `/lumi`",
                  },
                  {
                    label: "Retention",
                    value: read.ok
                      ? countLabel(read.config.keepCount, "backup")
                      : "Unavailable · check `/lumi`",
                  },
                  {
                    label: "Latest",
                    value: `${formatTimestamp(latest.createdAt, "R")} · ${latest.reason}`,
                  },
                ],
              },
              {
                label: "Stored",
                rows: backups.map(
                  (backup) =>
                    `• ${formatTimestamp(backup.createdAt, "R")} — \`${backup.id}\` · ${backup.reason}\n-# ${statsLine(backup)}`,
                ),
              },
            ],
            [],
            {
              thumbnailUrl: interaction.guild?.iconURL({ size: 256 }) ?? undefined,
              footer: "Restore with `/backup restore` and the backup ID.",
            },
          ),
        ),
      );
      return;
    }

    const guild = interaction.guild;
    if (!guild) return;
    const requestedId = interaction.options.getString("id");
    const backup = requestedId
      ? await backupById(services, guildId, requestedId)
      : await latestBackup(services, guildId);
    if (!backup) {
      await interaction.reply(
        ephemeralCard(
          requestedId
            ? makeErrorCard("Backup not found", [
                { label: "ID", value: `\`${requestedId}\`` },
                {
                  label: "Next",
                  value: "Pick an ID from `/backup list` and try again.",
                },
              ])
            : makeEmptyCard(
                "No backup to restore",
                "This server has no snapshot stored yet.",
                "Run `/backup create` first.",
              ),
        ),
      );
      return;
    }

    const diff = previewBackupRestore(guild, backup.data);
    await interaction.reply(
      ephemeralCard(restorePreviewCard(backup, diff, interaction.user.id)),
    );
  },
};

function restoreSummarySections(
  backupId: string,
  result: Awaited<ReturnType<typeof restoreBackup>>,
  by?: string,
): CardSection[] {
  return [
    {
      label: "Backup",
      rows: [
        ...(by ? [{ label: "Restored by", value: by }] : []),
        { label: "ID", value: `\`${backupId}\`` },
      ],
    },
    {
      label: "Applied",
      rows: [
        {
          label: "Roles",
          value: `${result.rolesCreated} created · ${result.rolesUpdated} updated`,
        },
        {
          label: "Channels",
          value: `${result.channelsCreated} created · ${result.channelsUpdated} updated`,
        },
      ],
    },
    ...(result.warnings.length > 0
      ? [
          {
            label: "Warnings",
            rows: [
              ...result.warnings.slice(0, 4),
              ...(result.warnings.length > 4
                ? [`-# ${result.warnings.length - 4} more warnings.`]
                : []),
            ],
          },
        ]
      : []),
  ] satisfies CardSection[];
}

const restoreButtonListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: ButtonInteraction, services: ModuleServices) {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith(`${ButtonPrefix}:`)) return;

    const [, , action, backupId, userId] = interaction.customId.split(":");
    if (!action || !backupId || !userId) return;

    if (interaction.user.id !== userId) {
      await interaction.reply(
        ephemeralCard(
          makeWarningCard("Not your preview", [
            {
              label: "Next",
              value: "Run `/backup restore` to preview and restore this backup.",
            },
          ]),
        ),
      );
      return;
    }

    const guildId = interaction.guildId;
    const guild = interaction.guild;
    if (!guildId || !guild) return;

    if (action === "cancel") {
      await interaction.update(
        ephemeralCard(
          makeWarningCard("Restore cancelled", [
            { label: "Effect", value: "No roles or channels were changed." },
          ]),
        ),
      );
      return;
    }

    if (action !== "confirm") return;

    if (!services.modules.isEnabled(guildId, ModuleName)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Backups are off", [
            {
              label: "Next",
              value: "Enable the backups module in `/lumi`, then restore again.",
            },
          ]),
        ),
      );
      return;
    }

    const member = await guild.members
      .fetch(interaction.user.id)
      .catch(() => null);
    if (
      !member ||
      !(await hasPermitAccess(
        services,
        {
          guildId: guild.id,
          userId: member.id,
          roleIds: roleIdsFrom(member, guild.id),
          guildOwnerId: guild.ownerId,
        },
        "admin.config",
        { memberPermissions: member.permissions },
      ))
    ) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("You cannot restore backups", [
            {
              label: "Why",
              value: "You no longer hold the `admin.config` permit.",
            },
            { label: "Next", value: "Ask an admin to restore it for you." },
          ]),
        ),
      );
      return;
    }

    await interaction.deferUpdate();
    try {
      let acquired = false;
      const locked = await withKeyLock(
        services,
        securityKey("backups", "restore-lock", guildId),
        async () => {
          acquired = true;
          const backup = await backupById(services, guildId, backupId);
          if (!backup) {
            return {
              kind: "missing" as const,
            };
          }
          const result = await restoreBackup(services, guild, backup.data);
          return {
            kind: "restored" as const,
            backup,
            result,
          };
        },
        { lockTtlMs: 60_000, deadlineMs: 5_000 },
      ).catch((error) => {
        if (acquired) throw error;
        return null;
      });

      if (!locked) {
        await interaction.editReply(
          ephemeralCard(
            makeWarningCard("Another restore is running", [
              {
                label: "Next",
                value: "Wait for it to finish, then restore again.",
              },
            ]),
          ),
        );
        return;
      }

      if (locked.kind === "missing") {
        await interaction.editReply(
          ephemeralCard(
            makeErrorCard("Backup not found", [
              { label: "ID", value: `\`${backupId}\`` },
              {
                label: "Next",
                value: "Pick an ID from `/backup list` and try again.",
              },
            ]),
          ),
        );
        return;
      }

      const { backup, result } = locked;
      const sections = restoreSummarySections(backup.id, result);

      await interaction.editReply(
        ephemeralCard(
          result.aborted
            ? makeErrorCard("Backup restore stopped", sections)
            : result.warnings.length > 0
              ? makeWarningCard("Backup restored with warnings", sections)
              : makeSuccessCard("Backup restored", sections),
        ),
      );
      await sendSecurityLog(
        services,
        guildId,
        securityCard(
          result.aborted
            ? "Backup restore stopped"
            : result.warnings.length > 0
              ? "Backup restored with warnings"
              : "Backup restored",
          restoreSummarySections(backup.id, result, `<@${interaction.user.id}>`),
          {
            accent: result.aborted
              ? "danger"
              : result.warnings.length > 0
                ? "warning"
                : "success",
          },
        ),
      );
    } catch (error) {
      services.observability?.logger?.warn?.("backup restore failed", {
        guildId,
        backupId,
        error: errorMessage(error),
      });
      await interaction
        .editReply(
          ephemeralCard(
            makeErrorCard("Backup restore failed", [
              { label: "ID", value: `\`${backupId}\`` },
              {
                label: "Why",
                value: "I hit an internal error partway through the restore.",
              },
              {
                label: "Next",
                value:
                  "Check my **Manage Roles** and **Manage Channels** permissions, then try again.",
              },
            ]),
          ),
        )
        .catch(() => undefined);
    }
  },
};

async function handleBackupRpc(
  action: "preview" | "restore",
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const guildId = ctx.params.guildId;
  const backupId = ctx.params.backupId;
  if (!guildId || !backupId) {
    ctx.finish(400, { error: "invalid_path" });
    return;
  }

  const guild = services.client.guilds.cache.get(guildId) ?? null;
  if (!guild) {
    ctx.finish(404, { error: "guild_not_found" });
    return;
  }

  let backup: BackupRecord | null = null;
  try {
    backup = await backupById(services, guildId, backupId);
  } catch {
    ctx.finish(500, { error: "internal_error" });
    return;
  }

  if (!backup) {
    ctx.finish(404, { error: "backup_not_found" });
    return;
  }

  const summary = {
    id: backup.id,
    reason: backup.reason,
    createdAt: backup.createdAt,
    stats: backupStats(backup.data),
  };

  if (action === "preview") {
    const diff = previewBackupRestore(guild, backup.data);
    ctx.finish(200, { backup: summary, diff });
    return;
  }

  try {
    const result = await restoreBackup(services, guild, backup.data);
    ctx.finish(200, { backup: summary, result });
  } catch {
    ctx.finish(500, { error: "restore_failed" });
  }
}

const backupsModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Backups",
  emoji: "💾",
  description: "Periodic server structure snapshots for auto-recovery",
  version: "2.0.0",
  config: BackupsConfigSchema,
  commands: [backupCommand],
  listeners: [restoreButtonListener],
  tasks: [backupTask],
  async onLoad(services) {
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    const disposers: Disposer[] = [];
    if (services.rpc) {
      disposers.push(
        services.rpc.registerRoute({
          path: "/api/v1/guilds/:guildId/backups/:backupId/preview",
          method: "GET",
          handler: (ctx, svc) => handleBackupRpc("preview", ctx, svc),
        }),
        services.rpc.registerRoute({
          path: "/api/v1/guilds/:guildId/backups/:backupId/restore",
          method: "POST",
          handler: (ctx, svc) => handleBackupRpc("restore", ctx, svc),
        }),
        services.rpc.registerRoute({
          path: "/api/v1/guilds/:guildId/backups/:backupId",
          method: "DELETE",
          handler: handleBackupDelete,
        }),
      );
    }
    return disposers;
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default backupsModule;
