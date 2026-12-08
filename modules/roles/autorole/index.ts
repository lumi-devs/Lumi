import {
  type CommandDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import {
  ephemeralCard,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
  settingsCard,
} from "@lumi/ui";
import { type GuildMember, type Role, SlashCommandBuilder } from "discord.js";
import { formatDuration } from "../../shared/duration.js";
import {
  botMember,
  canManageGuildRole,
  fetchMember,
  parseRoleIds,
  resolveActorMember,
  roleMentions,
} from "../../shared/roles.js";
import { countLabel } from "../../shared/ui-text.js";
import {
  AutoroleConfigSchema,
  AutoroleModuleName,
  getAutoroleConfig,
  saveAutoroleConfig,
} from "./config.js";
import { evaluateAutoroleCandidate, selectRolesToAssign } from "./logic.js";
import {
  cancelPendingAutoroles,
  countPendingAutoroles,
  enqueueAutorole,
  processPendingAutoroles,
  releasePendingAutoroles,
} from "./store.js";

const PermitNode = "roles.autorole";

function knownRoles(
  guildRoles: Map<string, Role>,
  roleIds: string[],
): string[] {
  return roleIds.filter((roleId) => guildRoles.has(roleId));
}

function parseOptionalRoleIds(value: string | null): string[] | null {
  if (value === null) return null;
  return parseRoleIds(value);
}

const autoroleCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("autorole")
    .setDescription("Configure join autoroles")
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("Set the roles assigned on join")
        .addStringOption((option) =>
          option
            .setName("roles")
            .setDescription(
              "Role mentions or IDs, separated by spaces or commas",
            )
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName("delay")
            .setDescription("Delay in seconds before roles are assigned")
            .setMinValue(0)
            .setMaxValue(604800)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("filters")
        .setDescription("Set autorole eligibility filters")
        .addIntegerOption((option) =>
          option
            .setName("min_age_hours")
            .setDescription("Minimum account age in hours")
            .setMinValue(0)
            .setMaxValue(8760)
            .setRequired(false),
        )
        .addStringOption((option) =>
          option
            .setName("required_roles")
            .setDescription(
              "Roles where the member needs at least one (mentions/IDs)",
            )
            .setRequired(false),
        )
        .addStringOption((option) =>
          option
            .setName("ignored_roles")
            .setDescription(
              "Roles that make a member ineligible (mentions/IDs)",
            )
            .setRequired(false),
        )
        .addBooleanOption((option) =>
          option
            .setName("ignore_bots")
            .setDescription("Skip bot accounts")
            .setRequired(false),
        )
        .addBooleanOption((option) =>
          option
            .setName("only_on_join")
            .setDescription("Only apply from the join listener")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("delay")
        .setDescription("Set the delay before roles are assigned")
        .addIntegerOption((option) =>
          option
            .setName("seconds")
            .setDescription("Delay in seconds, 0 for immediate")
            .setMinValue(0)
            .setMaxValue(604800)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("run")
        .setDescription("Process pending autoroles now, or queue one member")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Queue this member using the configured filters")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName("resume").setDescription("Resume the pending autorole queue"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("cancel")
        .setDescription("Cancel pending autoroles")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Only cancel this member's pending autoroles")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("status")
        .setDescription("Show autorole configuration and queue"),
    ),
  prefixOnly: true,
  requiredPermit: PermitNode,
  async execute(interaction, services) {
    const guild = interaction.guild;
    if (!guild) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", [
            { label: "Why", value: "Autorole works per server." },
            { label: "Next", value: "Run `/autorole status` inside a server." },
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
          makeErrorCard("You cannot manage autorole", [
            {
              label: "Why",
              value: "You need **Manage Server** or the `roles.autorole` permit.",
            },
            { label: "Next", value: "Ask an admin for access." },
          ]),
        ),
      );
      return;
    }

    const subcommand = interaction.options.getSubcommand();
    const config = await getAutoroleConfig(services, guild.id);

    if (subcommand === "set") {
      const roleIds = knownRoles(
        guild.roles.cache,
        parseRoleIds(interaction.options.getString("roles", true)),
      );
      if (roleIds.length === 0) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("No usable roles", [
              {
                label: "Why",
                value:
                  "None of the roles you gave exist in this server.",
              },
              {
                label: "Next",
                value: "Mention at least one role from this server.",
              },
            ]),
          ),
        );
        return;
      }
      const bot = await botMember(guild);
      const actor = await resolveActorMember(
        guild,
        interaction.user.id,
        interaction.member,
      );
      for (const roleId of roleIds) {
        const role = guild.roles.cache.get(roleId);
        if (!role) continue;
        const decision = canManageGuildRole(guild, bot, actor, role);
        if (!decision.allowed) {
          await interaction.reply(
            ephemeralCard(
              makeErrorCard("Cannot manage that role", [
                { label: "Role", value: `<@&${roleId}>` },
                { label: "Why", value: decision.reason },
                {
                  label: "Next",
                  value: "Move my role above it, then run this again.",
                },
              ]),
            ),
          );
          return;
        }
      }
      const delay = interaction.options.getInteger("delay");
      const next = {
        ...config,
        roleIds,
        ...(delay === null ? {} : { delaySeconds: delay }),
      };
      if (!(await saveAutoroleConfig(services, guild.id, next))) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Settings were not saved", [
              { label: "Why", value: "The config write failed." },
              { label: "Next", value: "Try again, then check database access." },
            ]),
          ),
        );
        return;
      }
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Autoroles updated", [
            { label: "Roles", value: roleMentions(roleIds) },
            { label: "Delay", value: formatDuration(next.delaySeconds * 1000) },
          ]),
        ),
      );
      return;
    }

    if (subcommand === "filters") {
      const required = parseOptionalRoleIds(
        interaction.options.getString("required_roles"),
      );
      const ignored = parseOptionalRoleIds(
        interaction.options.getString("ignored_roles"),
      );
      const minAge = interaction.options.getInteger("min_age_hours");
      const ignoreBots = interaction.options.getBoolean("ignore_bots");
      const onlyOnJoin = interaction.options.getBoolean("only_on_join");
      const next = {
        ...config,
        ...(required === null
          ? {}
          : { requiredRoleIds: knownRoles(guild.roles.cache, required) }),
        ...(ignored === null
          ? {}
          : { ignoredRoleIds: knownRoles(guild.roles.cache, ignored) }),
        ...(minAge === null ? {} : { minAccountAgeHours: minAge }),
        ...(ignoreBots === null ? {} : { ignoreBots }),
        ...(onlyOnJoin === null ? {} : { onlyOnJoin }),
      };
      if (!(await saveAutoroleConfig(services, guild.id, next))) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Filters were not saved", [
              { label: "Why", value: "The config write failed." },
              { label: "Next", value: "Try again, then check database access." },
            ]),
          ),
        );
        return;
      }
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Autorole filters updated", [
            {
              label: "Minimum account age",
              value:
                next.minAccountAgeHours > 0
                  ? `${next.minAccountAgeHours} hours`
                  : "Off",
            },
            { label: "Required roles", value: roleMentions(next.requiredRoleIds) },
            { label: "Ignored roles", value: roleMentions(next.ignoredRoleIds) },
            { label: "Ignore bots", value: next.ignoreBots ? "Yes" : "No" },
            { label: "Only on join", value: next.onlyOnJoin ? "Yes" : "No" },
          ]),
        ),
      );
      return;
    }

    if (subcommand === "delay") {
      const seconds = interaction.options.getInteger("seconds", true);
      if (
        !(await saveAutoroleConfig(services, guild.id, {
          ...config,
          delaySeconds: seconds,
        }))
      ) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Delay was not saved", [
              { label: "Why", value: "The config write failed." },
              { label: "Next", value: "Try again, then check database access." },
            ]),
          ),
        );
        return;
      }
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Autorole delay updated", [
            {
              label: "Delay",
              value:
                seconds > 0
                  ? formatDuration(seconds * 1000)
                  : "Immediate on join",
            },
          ]),
        ),
      );
      return;
    }

    if (subcommand === "run") {
      const target = interaction.options.getUser("user");
      if (target) {
        const member = await fetchMember(guild, target.id);
        if (!member) {
          await interaction.reply(
            ephemeralCard(
              makeErrorCard("Member not found", [
                { label: "Why", value: "That user is not in this server." },
                { label: "Next", value: "Pick a current member." },
              ]),
            ),
          );
          return;
        }
        const decision = evaluateAutoroleCandidate(
          {
            isBot: member.user.bot,
            accountAgeMs: Date.now() - member.user.createdTimestamp,
            roleIds: [...member.roles.cache.keys()],
            isJoin: true,
          },
          config,
        );
        if (!decision.eligible) {
          await interaction.reply(
            ephemeralCard(
              makeWarningCard("Not eligible", [
                { label: "Why", value: decision.reason },
                {
                  label: "Next",
                  value:
                    "Adjust `/autorole filters`, or queue the member without filters.",
                },
              ]),
            ),
          );
          return;
        }
        const roleIds = selectRolesToAssign(config.roleIds, [
          ...member.roles.cache.keys(),
        ]);
        await enqueueAutorole(services, {
          guildId: guild.id,
          userId: member.id,
          roleIds,
          delaySeconds: 0,
        });
      }
      const result = await processPendingAutoroles(services, {
        guildId: guild.id,
        ...(target ? { userId: target.id } : {}),
        force: true,
      });
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Autorole queue processed", [
            { label: "Assigned", value: countLabel(result.processed, "member") },
            ...(result.failed > 0
              ? [{ label: "Failed", value: countLabel(result.failed, "member") }]
              : []),
            ...(result.failed > 0
              ? [
                  {
                    label: "Next",
                    value:
                      "Failed entries retry with backoff until the attempt limit.",
                  },
                ]
              : []),
          ]),
        ),
      );
      return;
    }

    if (subcommand === "resume") {
      if (
        !(await saveAutoroleConfig(services, guild.id, {
          ...config,
          paused: false,
        }))
      ) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Queue was not resumed", [
              { label: "Why", value: "The config write failed." },
              { label: "Next", value: "Try again, then check database access." },
            ]),
          ),
        );
        return;
      }
      await releasePendingAutoroles(services, guild.id);
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Autorole resumed", [
            { label: "Queue", value: "Running every minute" },
            {
              label: "Next",
              value: "Pending members are processed on the next minute tick.",
            },
          ]),
        ),
      );
      return;
    }

    if (subcommand === "cancel") {
      const target = interaction.options.getUser("user");
      const cancelled = await cancelPendingAutoroles(
        services,
        guild.id,
        target?.id,
      );
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Autorole queue cancelled", [
            {
              label: "Cancelled",
              value: countLabel(cancelled, "pending entry", "pending entries"),
            },
            ...(target ? [{ label: "Member", value: `<@${target.id}>` }] : []),
          ]),
        ),
      );
      return;
    }

    const pending = await countPendingAutoroles(services, guild.id);
    const enabled = services.modules.isEnabled(guild.id, AutoroleModuleName);
    await interaction.reply(
      ephemeralCard(
        settingsCard(
          "Autorole",
          "Roles added when a member joins, with optional filters and a delay",
          [
            {
              label: "On join",
              rows: [
                { label: "Roles", value: roleMentions(config.roleIds) },
                {
                  label: "Delay",
                  value:
                    config.delaySeconds > 0
                      ? formatDuration(config.delaySeconds * 1000)
                      : "Immediate",
                },
                {
                  label: "Queue",
                  value: config.paused ? "Paused" : "Running every minute",
                },
                { label: "Waiting", value: countLabel(pending, "member") },
              ],
            },
            {
              label: "Filters",
              rows: [
                {
                  label: "Minimum account age",
                  value:
                    config.minAccountAgeHours > 0
                      ? `${config.minAccountAgeHours} hours`
                      : "Off",
                },
                {
                  label: "Required roles",
                  value: roleMentions(config.requiredRoleIds),
                },
                {
                  label: "Ignored roles",
                  value: roleMentions(config.ignoredRoleIds),
                },
                {
                  label: "Ignore bots",
                  value: config.ignoreBots ? "Yes" : "No",
                },
                {
                  label: "Only on join",
                  value: config.onlyOnJoin ? "Yes" : "No",
                },
              ],
            },
          ],
          [],
          {
            statusBadge: {
              status: enabled && !config.paused ? "online" : "paused",
              label: enabled ? (config.paused ? "Paused" : "Active") : "Off",
            },
            thumbnailUrl:
              interaction.guild?.iconURL({ size: 256 }) ?? undefined,
            footer: config.paused
              ? "Pending members stay queued until `/autorole resume`."
              : undefined,
          },
        ),
      ),
    );
  },
};

const onMemberAddListener: ListenerDefinition = {
  event: "guildMemberAdd",
  async handler(member: GuildMember, services: ModuleServices) {
    const guild = member.guild;
    if (!services.modules.isEnabled(guild.id, "autorole")) return;
    const config = await getAutoroleConfig(services, guild.id);
    const decision = evaluateAutoroleCandidate(
      {
        isBot: member.user.bot,
        accountAgeMs: Date.now() - member.user.createdTimestamp,
        roleIds: [...member.roles.cache.keys()],
        isJoin: true,
      },
      config,
    );
    if (!decision.eligible) return;

    const roleIds = selectRolesToAssign(config.roleIds, [
      ...member.roles.cache.keys(),
    ]);
    if (roleIds.length === 0) return;

    await enqueueAutorole(services, {
      guildId: guild.id,
      userId: member.id,
      roleIds,
      delaySeconds: config.delaySeconds,
    });
    if (config.delaySeconds === 0) {
      await processPendingAutoroles(services, {
        guildId: guild.id,
        userId: member.id,
        limit: 1,
      });
    }
  },
};

const autoroleModule: ModuleDefinition = defineModule({
  name: "autorole",
  displayName: "Autorole",
  emoji: "🚪",
  description:
    "Multi-role autorole on join with filters, optional delay, and a durable pending queue",
  version: "2.0.0",
  config: AutoroleConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      return services.db.roles.autorole.findByUser(guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      const deleted = await services.db.roles.autorole.cancel(
        guildId,
        userId,
      );
      return { deleted };
    },
  },
  commands: [autoroleCommand],
  listeners: [onMemberAddListener],
  tasks: [
    {
      name: "pending",
      cron: "*/1 * * * *",
      async handler(services: ModuleServices) {
        await processPendingAutoroles(services, {});
      },
    },
  ],
  async onLoad(services) {
    services.observability.logger.info("[autorole] Module loaded");
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info("[autorole] Module unloaded");
  },
});

export default autoroleModule;
