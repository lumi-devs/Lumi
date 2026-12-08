import {
  type CommandDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import {
  type CardAccent,
  type CardReply,
  type CardSection,
  ephemeralCard,
  formatTimestamp,
  makeCard,
  makeEmptyCard,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import { type GuildMember, SlashCommandBuilder } from "discord.js";
import {
  botMember,
  canManageGuildRole,
  parseRoleIds,
  resolveActorMember,
  roleMentions,
} from "../../shared/roles.js";
import { countLabel } from "../../shared/ui-text.js";
import { BulkRoleConfigSchema } from "./config.js";
import {
  type BulkCandidate,
  type BulkRoleAction,
  type BulkRoleFilter,
  type BulkRoleFilterMode,
  countBulkMatches,
  parseFilterDate,
  selectBulkMatches,
  selectBulkRoleChanges,
} from "./filter.js";
import { processBulkRoleJobs } from "./runner.js";
import {
  type BulkRoleJob,
  createBulkRoleJob,
  getBulkRoleJob,
  listGuildBulkRoleJobs,
  setBulkRoleJobStatus,
} from "./store.js";
import {
  cancelJobStatus,
  isTerminalJob,
  progressBar,
  progressPercent,
  resumeJobStatus,
} from "./worker-logic.js";

const PermitNode = "roles.bulkrole";

interface CandidateSnapshot extends BulkCandidate {
  readonly member: GuildMember;
}

const FilterLabels: Record<BulkRoleFilterMode, string> = {
  all: "All members",
  has_roles: "Has any listed role",
  missing_roles: "Missing every listed role",
  joined_before: "Joined before a date",
  joined_after: "Joined after a date",
  only_humans: "Humans only",
  only_bots: "Bots only",
};

const StatusLabels: Record<BulkRoleJob["status"], string> = {
  pending: "Pending",
  running: "Running",
  paused: "Paused",
  completed: "Completed",
  cancelled: "Cancelled",
  failed: "Failed",
};

const StatusAccents: Record<BulkRoleJob["status"], CardAccent> = {
  pending: "info",
  running: "info",
  paused: "warning",
  completed: "success",
  cancelled: "muted",
  failed: "danger",
};

function actionLabel(job: BulkRoleJob): string {
  return `${job.action === "remove" ? "Remove" : "Add"} ${roleMentions([job.roleId])}`;
}

function jobSummary(job: BulkRoleJob): string {
  return `• \`${job.id}\` — ${actionLabel(job)}\n-# ${StatusLabels[job.status]} · ${job.processed} of ${job.total} processed · ${job.failed} failed`;
}

function jobCard(job: BulkRoleJob): CardReply {
  const errorLine = job.lastError?.replace(/\s+/g, " ").slice(0, 160);
  return makeCard(StatusAccents[job.status], "Bulk role job", [
    {
      label: "Job",
      rows: [
        { label: "ID", value: `\`${job.id}\`` },
        { label: "Action", value: actionLabel(job) },
        { label: "Started", value: formatTimestamp(job.createdAt, "R") },
      ],
    },
    {
      label: "Progress",
      rows: [
        {
          label: "Done",
          value: `${progressBar(job, 12)} ${progressPercent(job)}%`,
        },
        { label: "Processed", value: `${job.processed} / ${job.total}` },
        { label: "Failed", value: String(job.failed) },
      ],
    },
    ...(errorLine
      ? [{ label: "Last error", rows: [errorLine] } satisfies CardSection]
      : []),
  ], {
    statusBadge: {
      status: job.status,
      label: StatusLabels[job.status],
    },
    footer:
      job.status === "running" || job.status === "pending"
        ? "One batch runs every minute."
        : undefined,
  });
}

async function snapshotMembers(
  services: ModuleServices,
  guildId: string,
): Promise<CandidateSnapshot[] | null> {
  const guild = services.client.guilds.cache.get(guildId);
  if (!guild) return null;
  const fetched = await guild.members.fetch().catch(() => null);
  if (!fetched) return null;
  return [...fetched.values()].map((member) => ({
    member,
    isBot: member.user.bot,
    roleIds: [...member.roles.cache.keys()],
    joinedAtMs: member.joinedTimestamp ?? 0,
  }));
}

function buildFilter(
  mode: BulkRoleFilterMode,
  roleIds: string[],
  before: string | null,
  after: string | null,
): BulkRoleFilter | string {
  if (mode === "has_roles" || mode === "missing_roles") {
    if (roleIds.length === 0) {
      return "Provide at least one role ID in `filter_roles` for this filter.";
    }
  }
  if (mode === "joined_before" && parseFilterDate(before) === null) {
    return "Provide a valid ISO date in `before` for the joined_before filter.";
  }
  if (mode === "joined_after" && parseFilterDate(after) === null) {
    return "Provide a valid ISO date in `after` for the joined_after filter.";
  }
  return { mode, roleIds, before, after };
}

const bulkRoleCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("bulkrole")
    .setDescription("Run resumable bulk role jobs")
    .addSubcommand((sub) =>
      sub
        .setName("start")
        .setDescription("Start a bulk role job, or preview it with dry run")
        .addRoleOption((option) =>
          option
            .setName("role")
            .setDescription("Role to add or remove")
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("action")
            .setDescription("Add or remove the role")
            .setRequired(true)
            .addChoices(
              { name: "Add", value: "add" },
              { name: "Remove", value: "remove" },
            ),
        )
        .addStringOption((option) =>
          option
            .setName("filter")
            .setDescription("Member filter")
            .setRequired(true)
            .addChoices(
              { name: "All members", value: "all" },
              { name: "Has any listed role", value: "has_roles" },
              { name: "Missing all listed roles", value: "missing_roles" },
              { name: "Joined before date", value: "joined_before" },
              { name: "Joined after date", value: "joined_after" },
              { name: "Only humans", value: "only_humans" },
              { name: "Only bots", value: "only_bots" },
            ),
        )
        .addStringOption((option) =>
          option
            .setName("filter_roles")
            .setDescription("Role mentions or IDs for has_roles/missing_roles")
            .setRequired(false),
        )
        .addStringOption((option) =>
          option
            .setName("before")
            .setDescription("ISO date for joined_before")
            .setRequired(false),
        )
        .addStringOption((option) =>
          option
            .setName("after")
            .setDescription("ISO date for joined_after")
            .setRequired(false),
        )
        .addBooleanOption((option) =>
          option
            .setName("dry_run")
            .setDescription("Preview counts without changing roles")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("status")
        .setDescription("Show a job or the latest jobs")
        .addStringOption((option) =>
          option.setName("job").setDescription("Job ID").setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("progress")
        .setDescription("Show progress for a job or the latest jobs")
        .addStringOption((option) =>
          option.setName("job").setDescription("Job ID").setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("cancel")
        .setDescription("Cancel a pending or paused job")
        .addStringOption((option) =>
          option.setName("job").setDescription("Job ID").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("pause")
        .setDescription("Pause a pending or running job")
        .addStringOption((option) =>
          option.setName("job").setDescription("Job ID").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("resume")
        .setDescription("Resume a paused job")
        .addStringOption((option) =>
          option.setName("job").setDescription("Job ID").setRequired(true),
        ),
    ),
  requiredPermit: PermitNode,
  async execute(interaction, services) {
    const guild = interaction.guild;
    if (!guild) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", [
            { label: "Why", value: "Bulk role works per server." },
            { label: "Next", value: "Run `/bulkrole status` inside a server." },
          ]),
        ),
      );
      return;
    }
    if (
      !(await hasPermitAccess(
        services,
        permitActorFromInteraction(interaction),
        PermitNode,
        { memberPermissions: interaction.memberPermissions ?? null },
      ))
    ) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("You cannot run bulk roles", [
            {
              label: "Why",
              value: "You need **Manage Server** or the `roles.bulkrole` permit.",
            },
            { label: "Next", value: "Ask an admin for access." },
          ]),
        ),
      );
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === "start") {
      const role = interaction.options.getRole("role", true);
      const action = interaction.options.getString(
        "action",
        true,
      ) as BulkRoleAction;
      const mode = interaction.options.getString(
        "filter",
        true,
      ) as BulkRoleFilterMode;
      const filterRoles = parseRoleIds(
        interaction.options.getString("filter_roles"),
      );
      const before = interaction.options.getString("before");
      const after = interaction.options.getString("after");
      const dryRun = interaction.options.getBoolean("dry_run") ?? false;
      const built = buildFilter(mode, filterRoles, before, after);
      if (typeof built === "string") {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("That filter is incomplete", [
              { label: "Why", value: built },
              { label: "Next", value: "Fix the filter and run the job again." },
            ]),
          ),
        );
        return;
      }

      const bot = await botMember(guild);
      const guildRole = guild.roles.cache.get(role.id);
      if (!guildRole) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Role not found", [
              { label: "Why", value: "That role is not in this server." },
              { label: "Next", value: "Pick a role from this server." },
            ]),
          ),
        );
        return;
      }
      const actor = await resolveActorMember(
        guild,
        interaction.user.id,
        interaction.member,
      );
      const hierarchy = canManageGuildRole(guild, bot, actor, guildRole);
      if (!hierarchy.allowed && !dryRun) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Cannot manage that role", [
              { label: "Why", value: hierarchy.reason },
              {
                label: "Next",
                value: "Pick a role below both my highest role and yours.",
              },
            ]),
          ),
        );
        return;
      }

      const candidates = await snapshotMembers(services, guild.id);
      if (!candidates) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Could not load members", [
              {
                label: "Why",
                value: "Discord did not return the member list.",
              },
              {
                label: "Next",
                value: "Try again in a moment; large servers take longer.",
              },
            ]),
          ),
        );
        return;
      }

      const matched = countBulkMatches(candidates, built);
      const targetIds = selectBulkRoleChanges(
        candidates,
        built,
        action,
        role.id,
      ).map((entry) => entry.candidate.member.id);

      if (dryRun) {
        const samples = selectBulkMatches(candidates, built)
          .slice(0, 5)
          .map((candidate) => `<@${candidate.member.id}>`);
        await interaction.reply(
          ephemeralCard(
            makeCard("info", "Bulk role dry run", [
              {
                label: "Plan",
                rows: [
                  {
                    label: "Action",
                    value: `${action === "remove" ? "Remove" : "Add"} ${roleMentions([role.id])}`,
                  },
                  { label: "Filter", value: FilterLabels[built.mode] },
                  {
                    label: "Matched members",
                    value: countLabel(matched, "member"),
                  },
                  {
                    label: "Needs a change",
                    value: countLabel(targetIds.length, "member"),
                  },
                ],
              },
              ...(samples.length > 0
                ? [{ label: "Sample", rows: [samples.join(", ")] }]
                : []),
            ], {
              statusBadge: { status: "pending", label: "Preview" },
              footer: "No roles were changed.",
            }),
          ),
        );
        return;
      }

      if (targetIds.length === 0) {
        await interaction.reply(
          ephemeralCard(
            makeWarningCard("Nothing to change", [
              {
                label: "Why",
                value:
                  "No member matches the filter, or everyone already has the requested state.",
              },
              {
                label: "Next",
                value: "Widen the filter, or add `dry_run:false` again later.",
              },
            ]),
          ),
        );
        return;
      }

      const job = await createBulkRoleJob(services, {
        guildId: guild.id,
        roleId: role.id,
        action,
        filter: built,
        targetIds,
        createdBy: interaction.user.id,
      });
      await interaction.reply(
        ephemeralCard(
          makeCard("info", "Bulk role job started", [
            {
              label: "Job",
              rows: [
                { label: "ID", value: `\`${job.id}\`` },
                { label: "Action", value: actionLabel(job) },
                { label: "Filter", value: FilterLabels[built.mode] },
                { label: "Members", value: countLabel(job.total, "member") },
              ],
            },
            {
              label: "Progress",
              rows: [
                { label: "Processed", value: `0 / ${job.total}` },
                { label: "Batch", value: "One batch every minute" },
                {
                  label: "Follow",
                  value: "`/bulkrole progress` shows the live counters.",
                },
              ],
            },
          ], {
            statusBadge: { status: job.status, label: StatusLabels[job.status] },
          }),
        ),
      );
      return;
    }

    if (subcommand === "status" || subcommand === "progress") {
      const jobId = interaction.options.getString("job");
      if (jobId) {
        const job = await getBulkRoleJob(services, guild.id, jobId);
        if (!job) {
          await interaction.reply(
            ephemeralCard(
              makeErrorCard("Job not found", [
                { label: "ID", value: `\`${jobId}\`` },
                {
                  label: "Next",
                  value: "Run `/bulkrole status` without an ID to list jobs.",
                },
              ]),
            ),
          );
          return;
        }
        await interaction.reply(ephemeralCard(jobCard(job)));
        return;
      }
      const jobs = await listGuildBulkRoleJobs(services, guild.id);
      if (jobs.length === 0) {
        await interaction.reply(
          ephemeralCard(
            makeEmptyCard(
              "No bulk role jobs yet",
              "No bulk add or remove has run in this server.",
              "Start one with `/bulkrole start`.",
            ),
          ),
        );
        return;
      }
      const running = jobs.filter(
        (job) => job.status === "running" || job.status === "pending",
      ).length;
      await interaction.reply(
        ephemeralCard(
          makeCard("info", "Bulk role jobs", [
            {
              label: "Latest",
              rows: jobs.map((job) => jobSummary(job)),
            },
          ], {
            statusBadge: {
              status: running > 0 ? "online" : "paused",
              label: running > 0 ? `${running} running` : "Idle",
            },
            footer: "Add a job ID to `/bulkrole status` for the full breakdown.",
          }),
        ),
      );
      return;
    }

    const jobId = interaction.options.getString("job", true);
    const job = await getBulkRoleJob(services, guild.id, jobId);
    if (!job) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Job not found", [
            { label: "ID", value: `\`${jobId}\`` },
            {
              label: "Next",
              value: "Run `/bulkrole status` without an ID to list jobs.",
            },
          ]),
        ),
      );
      return;
    }

    if (subcommand === "cancel") {
      const status = cancelJobStatus(job.status);
      if (status === job.status && isTerminalJob(job.status)) {
        await interaction.reply(
          ephemeralCard(
            makeWarningCard("Job already finished", [
              { label: "Status", value: StatusLabels[job.status] },
              {
                label: "Next",
                value: "Start a new job with `/bulkrole start`.",
              },
            ]),
          ),
        );
        return;
      }
      await setBulkRoleJobStatus(services, guild.id, job.id, status);
      await interaction.reply(
        ephemeralCard(
          makeWarningCard("Job cancelled", [
            { label: "ID", value: `\`${job.id}\`` },
            {
              label: "Progress kept",
              value: `${job.processed} of ${job.total} processed`,
            },
            { label: "Effect", value: "No further batches will run." },
          ]),
        ),
      );
      return;
    }

    if (subcommand === "pause") {
      if (isTerminalJob(job.status)) {
        await interaction.reply(
          ephemeralCard(
            makeWarningCard("Job already finished", [
              { label: "Status", value: StatusLabels[job.status] },
              {
                label: "Next",
                value: "Start a new job with `/bulkrole start`.",
              },
            ]),
          ),
        );
        return;
      }
      await setBulkRoleJobStatus(services, guild.id, job.id, "paused");
      await interaction.reply(
        ephemeralCard(
          makeWarningCard("Job paused", [
            { label: "ID", value: `\`${job.id}\`` },
            {
              label: "Progress kept",
              value: `${job.processed} of ${job.total} processed`,
            },
            { label: "Next", value: "`/bulkrole resume` continues it." },
          ]),
        ),
      );
      return;
    }

    const status = resumeJobStatus(job.status);
    if (status === job.status) {
      await interaction.reply(
        ephemeralCard(
          makeWarningCard("This job cannot resume", [
            { label: "Status", value: StatusLabels[job.status] },
            {
              label: "Next",
              value: "Start a new job with `/bulkrole start`.",
            },
          ]),
        ),
      );
      return;
    }
    await setBulkRoleJobStatus(services, guild.id, job.id, status);
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Job resumed", [
          { label: "ID", value: `\`${job.id}\`` },
          {
            label: "Progress",
            value: `${job.processed} of ${job.total} processed`,
          },
          { label: "Next", value: "The next batch runs within a minute." },
        ]),
      ),
    );
  },
};

const workerListener: ListenerDefinition = {
  event: "clientReady",
  async handler(services: ModuleServices) {
    void processBulkRoleJobs(services).catch((error) =>
      services.observability?.logger?.warn?.(
        "[bulkrole] initial worker run failed",
        { error },
      ),
    );
  },
};

const bulkRoleModule: ModuleDefinition = defineModule({
  name: "bulkrole",
  displayName: "Bulk Role",
  emoji: "🧰",
  description:
    "Durable bulk add or remove role jobs with filters, dry-run previews, and resumable progress",
  version: "2.0.0",
  config: BulkRoleConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      return services.db.roles.bulkRole.listByCreator(guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      const result = await services.db.roles.bulkRole.anonymiseCreator(
        guildId,
        userId,
      );
      return { anonymised: result.count };
    },
  },
  commands: [bulkRoleCommand],
  listeners: [workerListener],
  tasks: [
    {
      name: "worker",
      cron: "*/1 * * * *",
      async handler(services: ModuleServices) {
        await processBulkRoleJobs(services);
      },
    },
  ],
  async onLoad(services) {
    services.observability.logger.info("[bulkrole] Module loaded");
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info("[bulkrole] Module unloaded");
  },
});

export default bulkRoleModule;
