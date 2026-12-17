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
import { hasPermitAccess, roleIdsFrom } from "@lumi/permits";
import {
  type CardReply,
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
  ChannelType,
  type Guild,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import {
  type BackupRecord,
  backupStats,
  createBackup,
  latestBackup,
  listBackups,
  pruneBackups,
  snapshotGuild,
  toBackupRecord,
} from "../../shared/backup-store/index.js";
import { authorizeDashboardActor } from "../../shared/dashboard-auth.js";
import { botMember } from "../../shared/roles.js";
import { isJsonRecord } from "../../shared/rpc.js";
import {
  backupRestoreLockKey,
  readModuleConfig,
  securityCard,
  securityKey,
  sendSecurityLog,
} from "../../shared/security.js";
import { countLabel, durationLabel } from "../../shared/ui-text.js";
import {
  restoreDrillCard,
  restoreLogCard,
  restorePreviewCard,
  restoreProgressCard,
  restoreSummaryCard,
  unsupportedBackupCard,
} from "./cards.js";
import { handleBackupDelete } from "./dashboard.js";
import {
  type RestoreDrill,
  runRestoreDrill,
} from "./drill.js";
import {
  createSafetySnapshot,
  executeRestore,
  type RestoreOutcome,
  type RestoreProgress,
  toRestoreResult,
} from "./executor.js";
import {
  backupVersionOf,
  buildRestorePlan,
  planDiff,
  type RestorePlan,
  SupportedBackupVersion,
} from "./plan.js";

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

type LoadedBackup =
  | { readonly kind: "ok"; readonly backup: BackupRecord }
  | { readonly kind: "missing" }
  | { readonly kind: "unsupported"; readonly version: number | null }
  | { readonly kind: "invalid" };

async function loadBackup(
  services: ModuleServices,
  guildId: string,
  backupId: string | null,
): Promise<LoadedBackup> {
  const record = backupId
    ? await services.db.security.backupById(guildId, backupId)
    : await services.db.security.latestBackup(guildId);
  if (!record) return { kind: "missing" };
  const version = backupVersionOf(record.data);
  if (version !== SupportedBackupVersion) {
    return { kind: "unsupported", version };
  }
  const backup = toBackupRecord(record);
  return backup ? { kind: "ok", backup } : { kind: "invalid" };
}

function buildPlan(
  guild: Guild,
  backup: BackupRecord,
  prune: boolean,
  protectedChannelIds: readonly string[],
): RestorePlan {
  return buildRestorePlan({
    guildId: guild.id,
    backup: backup.data,
    current: snapshotGuild(guild),
    prune,
    protectedChannelIds,
  });
}

async function drillBackup(
  services: ModuleServices,
  guild: Guild,
  backup: BackupRecord,
): Promise<RestoreDrill> {
  const bot = await botMember(guild);
  const drill = runRestoreDrill({
    guildId: guild.id,
    backup: backup.data,
    current: snapshotGuild(guild),
    heldPermissions: bot?.permissions ?? null,
    botHighestPosition: bot?.roles.highest.position ?? null,
    botIsOwner: bot ? bot.id === guild.ownerId : false,
  });
  services.observability?.logger?.info?.("[backups] restore drill", {
    guildId: guild.id,
    backupId: backup.id,
    ok: drill.ok,
    errors: drill.findings.filter((finding) => finding.severity === "error")
      .length,
  });
  return drill;
}

type RestoreRun =
  | { readonly kind: "busy" }
  | { readonly kind: "snapshot-failed" }
  | {
      readonly kind: "done";
      readonly snapshot: BackupRecord;
      readonly outcome: RestoreOutcome;
    };

interface RestoreRunInput {
  readonly services: ModuleServices;
  readonly guild: Guild;
  readonly backup: BackupRecord;
  readonly prune: boolean;
  readonly protectedChannelIds: readonly string[];
  readonly onProgress?: ((progress: RestoreProgress) => Promise<void>) | undefined;
}

/**
 * The only restore path: lock, pre-restore snapshot, plan against the live
 * guild, then apply. Callers only render the outcome.
 */
async function runRestore(input: RestoreRunInput): Promise<RestoreRun> {
  const { services, guild, backup } = input;
  let acquired = false;
  const result = await withKeyLock(
    services,
    backupRestoreLockKey(guild.id),
    async (): Promise<RestoreRun> => {
      acquired = true;
      const snapshot = await createSafetySnapshot(services, guild, backup.id);
      if (!snapshot) return { kind: "snapshot-failed" };

      const plan = buildPlan(
        guild,
        backup,
        input.prune,
        input.protectedChannelIds,
      );
      const outcome = await executeRestore(guild, services, plan, {
        categoryRefs: new Set(
          backup.data.channels
            .filter((channel) => channel.type === ChannelType.GuildCategory)
            .map((channel) => channel.id),
        ),
        ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      });
      return { kind: "done", snapshot, outcome };
    },
    { lockTtlMs: 600_000, deadlineMs: 5_000 },
  ).catch((error) => {
    if (acquired) throw error;
    return { kind: "busy" as const };
  });
  return result;
}

const progressIntervalMs = 3_000;

function progressReporter(
  update: (card: CardReply) => Promise<unknown>,
): (progress: RestoreProgress) => Promise<void> {
  let last = 0;
  return async (progress) => {
    const now = Date.now();
    if (now - last < progressIntervalMs) return;
    last = now;
    await update(restoreProgressCard(progress)).catch(() => undefined);
  };
}

function busyCard(): CardReply {
  return ephemeralCard(
    makeWarningCard("Another restore is running", [
      {
        label: "Next",
        value: "Wait for it to finish, then restore again.",
      },
    ]),
  );
}

function snapshotFailedCard(): CardReply {
  return ephemeralCard(
    makeErrorCard("Restore not started", [
      {
        label: "Why",
        value: "I could not store the pre-restore safety snapshot.",
      },
      {
        label: "Next",
        value: "Check database access, then run the restore again.",
      },
    ]),
  );
}

async function replyMissingBackup(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  requestedId: string | null,
): Promise<void> {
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
}

async function resolveBackup(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
  guildId: string,
  requestedId: string | null,
): Promise<BackupRecord | null> {
  const loaded = await loadBackup(services, guildId, requestedId);
  if (loaded.kind === "ok") return loaded.backup;
  if (loaded.kind === "missing") {
    await replyMissingBackup(interaction, requestedId);
    return null;
  }
  if (loaded.kind === "unsupported") {
    await interaction.reply(
      ephemeralCard(unsupportedBackupCard(requestedId ?? "latest", loaded.version)),
    );
    return null;
  }
  await interaction.reply(
    ephemeralCard(
      makeErrorCard("Backup is unreadable", [
        { label: "ID", value: requestedId ? `\`${requestedId}\`` : "Latest" },
        {
          label: "Why",
          value: "The stored snapshot does not match any known format.",
        },
        { label: "Next", value: "Create a fresh backup with `/backup create`." },
      ]),
    ),
  );
  return null;
}

const backupCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("backup")
    .setDescription("Create, list, verify, or restore server structure backups")
    .addSubcommand((sub) =>
      sub.setName("create").setDescription("Create a backup now"),
    )
    .addSubcommand((sub) =>
      sub.setName("list").setDescription("List recent backups"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("restore")
        .setDescription("Preview or apply a backup")
        .addStringOption((option) =>
          option
            .setName("id")
            .setDescription("Backup ID (defaults to the latest backup)")
            .setRequired(false),
        )
        .addBooleanOption((option) =>
          option
            .setName("dry_run")
            .setDescription("Show the per-resource diff and stop")
            .setRequired(false),
        )
        .addBooleanOption((option) =>
          option
            .setName("confirm")
            .setDescription("Apply the restore now")
            .setRequired(false),
        )
        .addBooleanOption((option) =>
          option
            .setName("prune")
            .setDescription(
              "Also delete roles and channels that are not in the backup",
            )
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("verify")
        .setDescription("Validate a backup without applying it")
        .addStringOption((option) =>
          option
            .setName("id")
            .setDescription("Backup ID (defaults to the latest backup)")
            .setRequired(false),
        ),
    ),
  guildOnly: true,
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
            "Server structure snapshots you can verify, restore, or let auto recovery use",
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
              footer: "Verify with `/backup verify`; restore with `/backup restore`.",
            },
          ),
        ),
      );
      return;
    }

    const guild = interaction.guild;
    if (!guild) return;
    const requestedId = interaction.options.getString("id");
    const backup = await resolveBackup(
      interaction,
      services,
      guildId,
      requestedId,
    );
    if (!backup) return;

    const protectedChannelIds = [interaction.channelId].filter(
      (id): id is string => Boolean(id),
    );

    if (sub === "verify") {
      const drill = await drillBackup(services, guild, backup);
      await interaction.reply(ephemeralCard(restoreDrillCard(backup, drill)));
      return;
    }

    const prune = interaction.options.getBoolean("prune") ?? false;
    const confirm = interaction.options.getBoolean("confirm") ?? false;
    const dryRun = interaction.options.getBoolean("dry_run") ?? false;
    if (dryRun && confirm) {
      await interaction.reply(
        ephemeralCard(
          makeWarningCard("Pick one mode", [
            {
              label: "Why",
              value: "`dry_run` and `confirm` cannot be used together.",
            },
            {
              label: "Next",
              value: "Run the dry run first, then restore with `confirm:true`.",
            },
          ]),
        ),
      );
      return;
    }
    const plan = buildPlan(guild, backup, prune, protectedChannelIds);

    if (dryRun) {
      await interaction.reply(
        ephemeralCard(
          restorePreviewCard(backup, plan, {
            userId: interaction.user.id,
            prune,
            actionable: false,
          }),
        ),
      );
      return;
    }

    if (!confirm) {
      await interaction.reply(
        ephemeralCard(
          restorePreviewCard(backup, plan, {
            userId: interaction.user.id,
            prune,
            actionable: true,
          }),
        ),
      );
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const run = await runRestore({
      services,
      guild,
      backup,
      prune,
      protectedChannelIds,
      onProgress: progressReporter((card) => interaction.editReply(card)),
    });

    if (run.kind === "busy") {
      await interaction.editReply(busyCard());
      return;
    }
    if (run.kind === "snapshot-failed") {
      await interaction.editReply(snapshotFailedCard());
      return;
    }

    await interaction.editReply(
      restoreSummaryCard(
        backup.id,
        run.snapshot.id,
        run.outcome,
        interaction.user.id,
      ),
    );
    await sendSecurityLog(
      services,
      guildId,
      restoreLogCard(
        backup.id,
        run.snapshot.id,
        run.outcome,
        interaction.user.id,
      ),
    );
  },
};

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

    if (action !== "confirm" && action !== "prune") return;

    if (!services.modules.isEnabled(guildId, ModuleName)) {
      await interaction.update(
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
      await interaction.update(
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
      const loaded = await loadBackup(services, guildId, backupId);
      if (loaded.kind !== "ok") {
        await interaction.editReply(
          ephemeralCard(
            loaded.kind === "unsupported"
              ? unsupportedBackupCard(backupId, loaded.version)
              : makeErrorCard("Backup not found", [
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

      const run = await runRestore({
        services,
        guild,
        backup: loaded.backup,
        prune: action === "prune",
        protectedChannelIds: [interaction.channelId].filter(Boolean),
        onProgress: progressReporter((card) => interaction.editReply(card)),
      });

      if (run.kind === "busy") {
        await interaction.editReply(busyCard());
        return;
      }
      if (run.kind === "snapshot-failed") {
        await interaction.editReply(snapshotFailedCard());
        return;
      }

      await interaction.editReply(
        restoreSummaryCard(
          loaded.backup.id,
          run.snapshot.id,
          run.outcome,
          interaction.user.id,
        ),
      );
      await sendSecurityLog(
        services,
        guildId,
        restoreLogCard(
          loaded.backup.id,
          run.snapshot.id,
          run.outcome,
          interaction.user.id,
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

  let actorId: unknown;
  if (action === "preview") {
    actorId = ctx.url.searchParams.get("actorId");
  } else {
    const body = await ctx.readJsonBody().catch(() => null);
    if (!isJsonRecord(body)) {
      ctx.finish(400, { error: "invalid_body" });
      return;
    }
    actorId = body.actorId;
  }

  const actor = await authorizeDashboardActor(services, guildId, actorId);
  if (!actor.ok) {
    ctx.finish(actor.status, { error: actor.error });
    return;
  }
  const guild = actor.actor.guild;

  let loaded: LoadedBackup;
  try {
    loaded = await loadBackup(services, guildId, backupId);
  } catch {
    ctx.finish(500, { error: "internal_error" });
    return;
  }

  if (loaded.kind === "missing") {
    ctx.finish(404, { error: "backup_not_found" });
    return;
  }
  if (loaded.kind === "unsupported") {
    ctx.finish(409, { error: "unsupported_backup_version" });
    return;
  }
  if (loaded.kind !== "ok") {
    ctx.finish(422, { error: "invalid_backup" });
    return;
  }

  const { backup } = loaded;
  const summary = {
    id: backup.id,
    reason: backup.reason,
    createdAt: backup.createdAt,
    stats: backupStats(backup.data),
  };

  if (action === "preview") {
    const plan = buildPlan(guild, backup, false, []);
    ctx.finish(200, { backup: summary, diff: planDiff(plan) });
    return;
  }

  try {
    const run = await runRestore({
      services,
      guild,
      backup,
      prune: false,
      protectedChannelIds: [],
    });
    if (run.kind === "busy") {
      ctx.finish(409, { error: "restore_in_progress" });
      return;
    }
    if (run.kind === "snapshot-failed") {
      ctx.finish(500, { error: "snapshot_failed" });
      return;
    }
    ctx.finish(200, {
      backup: summary,
      result: toRestoreResult(run.outcome),
    });
  } catch {
    ctx.finish(500, { error: "restore_failed" });
  }
}

const backupsModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Backups",
  emoji: "💾",
  description: "Periodic server structure snapshots with verified restores",
  version: "2.1.0",
  config: BackupsConfigSchema,
  commands: [backupCommand],
  listeners: [restoreButtonListener],
  permitNodes: ["admin.config"],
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
