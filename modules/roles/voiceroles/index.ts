import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import {
  createPaginationRow,
  ephemeralCard,
  makeEmptyCard,
  makeErrorCard,
  makeSuccessCard,
  settingsCard,
} from "@lumi/ui";
import {
  ChannelType,
  type DMChannel,
  type NonThreadGuildBasedChannel,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type VoiceState,
} from "discord.js";
import { formatDuration } from "../../shared/duration.js";
import {
  botMember,
  canManageGuildRole,
  resolveActorMember,
  roleMentions,
} from "../../shared/roles.js";
import { countLabel } from "../../shared/ui-text.js";
import {
  getVoiceRolesConfig,
  VoiceRolesConfigSchema,
} from "./config.js";
import {
  getVoiceRoleMapping,
  listGuildVoiceSessions,
  listVoiceRoleMappings,
  setVoiceRoleEnabled,
  upsertVoiceRoleMapping,
} from "./store.js";
import {
  clearGraceExpiryTimers,
  deleteVoiceRoleMapping,
  expireVoiceGraceSessions,
  handleVoiceStateUpdate,
  reconcileVoiceSessions,
} from "./voice.js";

const PermitNode = "roles.voiceroles";
const SessionCountLimit = 1_000;
const ListPageSize = 5;
const ListCustomIdPrefix = "voiceroles:list:";

async function renderVoiceRolesListCard(
  services: ModuleServices,
  guildId: string,
  userId: string,
  requestedPage: number,
  iconUrl: string | undefined,
) {
  const mappings = await listVoiceRoleMappings(services, guildId);
  if (mappings.length === 0) {
    return makeEmptyCard(
      "No voice roles yet",
      "No channel is mapped to a role.",
      "Add one with `/voiceroles add`.",
    );
  }

  const config = await getVoiceRolesConfig(services, guildId);
  const sessions = await listGuildVoiceSessions(
    services,
    guildId,
    SessionCountLimit,
  ).catch(() => []);
  const enabled = mappings.filter((mapping) => mapping.enabled).length;
  const totalPages = Math.max(1, Math.ceil(mappings.length / ListPageSize));
  const page = Math.min(Math.max(0, requestedPage), totalPages - 1);
  const visible = mappings.slice(page * ListPageSize, (page + 1) * ListPageSize);
  const graceLabel = (seconds: number) =>
    seconds > 0 ? formatDuration(seconds * 1000) : "None";

  const actions =
    totalPages > 1
      ? [
          createPaginationRow({
            customIdPrefix: `${ListCustomIdPrefix}${userId}`,
            currentPage: page,
            totalPages,
          }),
        ]
      : [];

  return settingsCard(
    "Voice roles",
    "Roles granted while a member sits in a voice channel · add one with `/voiceroles add`",
    [
      {
        label: "Mappings",
        rows: visible.map((mapping) => ({
          label: `<#${mapping.channelId}>`,
          value: [
            roleMentions([mapping.roleId]),
            mapping.enabled ? "On" : "Off",
            `grace ${graceLabel(mapping.graceSeconds)}`,
            ...(mapping.categoryId
              ? [`category <#${mapping.categoryId}>`]
              : []),
          ].join(" · "),
        })),
      },
      {
        label: "State",
        rows: [
          {
            label: "Mappings",
            value: `${mappings.length} total · ${enabled} on`,
          },
          {
            label: "Default grace",
            value: graceLabel(config.defaultGraceSeconds),
          },
          {
            label: "Tracked sessions",
            value:
              sessions.length >= SessionCountLimit
                ? `${SessionCountLimit}+ members`
                : countLabel(sessions.length, "member"),
          },
        ],
      },
    ],
    actions,
    {
      statusBadge: {
        status: enabled > 0 ? "online" : "paused",
        label: enabled > 0 ? "Active" : "All off",
      },
      thumbnailUrl: iconUrl,
      footer:
        totalPages > 1
          ? `Page ${page + 1} of ${totalPages} · Reconciled every 10 minutes.`
          : "Reconciled every 10 minutes and on every voice state change.",
    },
  );
}

const voiceRolesCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("voice-roles")
    .setDescription("Manage roles assigned while members are in voice channels")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Map a voice or stage channel to a role")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Voice or stage channel")
            .addChannelTypes(
              ChannelType.GuildVoice,
              ChannelType.GuildStageVoice,
            )
            .setRequired(true),
        )
        .addRoleOption((option) =>
          option
            .setName("role")
            .setDescription("Role assigned while connected")
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName("grace")
            .setDescription("Seconds to keep the role after leaving")
            .setMinValue(0)
            .setMaxValue(86400)
            .setRequired(false),
        )
        .addChannelOption((option) =>
          option
            .setName("category")
            .setDescription("Also match every channel in this category")
            .addChannelTypes(ChannelType.GuildCategory)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a channel role mapping")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Mapped voice or stage channel")
            .addChannelTypes(
              ChannelType.GuildVoice,
              ChannelType.GuildStageVoice,
            )
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName("list").setDescription("List voice role mappings"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("toggle")
        .setDescription("Enable or disable a channel role mapping")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Mapped voice or stage channel")
            .addChannelTypes(
              ChannelType.GuildVoice,
              ChannelType.GuildStageVoice,
            )
            .setRequired(true),
        ),
    ),
  aliases: ["voiceroles"],
  prefixOnly: true,
  guildOnly: true,
  botPermissions: [PermissionFlagsBits.ManageRoles],
  requiredPermit: PermitNode,
  async execute(interaction, services) {
    const guild = interaction.guild;
    if (!guild) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", [
            { label: "Why", value: "Voice roles works per server." },
            { label: "Next", value: "Run `/voiceroles list` inside a server." },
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
          makeErrorCard("You cannot manage voice roles", [
            {
              label: "Why",
              value: "You need **Manage Server** or the `roles.voiceroles` permit.",
            },
            { label: "Next", value: "Ask an admin for access." },
          ]),
        ),
      );
      return;
    }

    const subcommand = interaction.options.getSubcommand();
    const config = await getVoiceRolesConfig(services, guild.id);

    if (subcommand === "add") {
      const channel = interaction.options.getChannel("channel", true);
      const role = interaction.options.getRole("role", true);
      const guildRole =
        guild.roles.cache.get(role.id) ??
        (await guild.roles.fetch(role.id).catch(() => null));
      if (!guildRole) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Role not found", [
              {
                label: "Why",
                value: "That role is not in this server.",
              },
              { label: "Next", value: "Pick a role from this server." },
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
      const hierarchy = canManageGuildRole(guild, bot, actor, guildRole);
      if (!hierarchy.allowed) {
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
      const category = interaction.options.getChannel("category");
      const grace = interaction.options.getInteger("grace");
      await upsertVoiceRoleMapping(services, {
        guildId: guild.id,
        channelId: channel.id,
        categoryId: category?.id ?? null,
        roleId: role.id,
        graceSeconds: grace ?? config.defaultGraceSeconds,
      });
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Voice role saved", [
            { label: "Channel", value: `<#${channel.id}>` },
            { label: "Role", value: `<@&${role.id}>` },
            {
              label: "Grace",
              value:
                (grace ?? config.defaultGraceSeconds) > 0
                  ? formatDuration((grace ?? config.defaultGraceSeconds) * 1000)
                  : "Removed immediately on leave",
            },
            ...(category
              ? [{ label: "Category", value: `<#${category.id}>` }]
              : []),
          ]),
        ),
      );
      return;
    }

    if (subcommand === "remove") {
      const channel = interaction.options.getChannel("channel", true);
      const removed = await deleteVoiceRoleMapping(
        services,
        guild.id,
        channel.id,
      );
      await interaction.reply(
        ephemeralCard(
          removed
            ? makeSuccessCard("Voice role removed", [
                { label: "Channel", value: `<#${channel.id}>` },
                {
                  label: "Effect",
                  value: "Members in that channel lose the role.",
                },
              ])
            : makeErrorCard("No mapping on that channel", [
                { label: "Channel", value: `<#${channel.id}>` },
                {
                  label: "Next",
                  value: "Run `/voiceroles list` to see the mapped channels.",
                },
              ]),
        ),
      );
      return;
    }

    if (subcommand === "toggle") {
      const channel = interaction.options.getChannel("channel", true);
      const existing = await getVoiceRoleMapping(
        services,
        guild.id,
        channel.id,
      );
      if (!existing) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("No mapping on that channel", [
              { label: "Channel", value: `<#${channel.id}>` },
              {
                label: "Next",
                value: "Run `/voiceroles list` to see the mapped channels.",
              },
            ]),
          ),
        );
        return;
      }
      const updated = await setVoiceRoleEnabled(
        services,
        guild.id,
        channel.id,
        !existing.enabled,
      );
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard(
            updated?.enabled ? "Voice role turned on" : "Voice role turned off",
            [
              { label: "Channel", value: `<#${channel.id}>` },
              { label: "Role", value: `<@&${existing.roleId}>` },
              {
                label: "Effect",
                value: updated?.enabled
                  ? "Members in the channel receive the role."
                  : "Nobody is granted or stripped until you turn it back on.",
              },
            ],
          ),
        ),
      );
      return;
    }

    const card = await renderVoiceRolesListCard(
      services,
      guild.id,
      interaction.user.id,
      0,
      interaction.guild?.iconURL({ size: 256 }) ?? undefined,
    );
    await interaction.reply(ephemeralCard(card));
  },
};

const voiceRolesListComponent: ComponentHandlerDefinition = {
  customIdPrefix: ListCustomIdPrefix,
  async handler(interaction, services) {
    if (!interaction.isButton()) return;
    const rest = interaction.customId.slice(ListCustomIdPrefix.length);
    const parts = rest.split(":");
    const ownerId = parts[0];
    const pageRaw = parts[2];
    if (!ownerId || interaction.user.id !== ownerId) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Not your menu", [
            { label: "Why", value: "Only the person who opened this list can page it." },
            { label: "Next", value: "Run `/voiceroles list` yourself." },
          ]),
        ),
      );
      return;
    }
    const guildId = interaction.guildId;
    if (!guildId) return;
    const page = Number.parseInt(pageRaw ?? "0", 10);
    const card = await renderVoiceRolesListCard(
      services,
      guildId,
      ownerId,
      Number.isFinite(page) ? page : 0,
      interaction.guild?.iconURL({ size: 256 }) ?? undefined,
    );
    await interaction.update(card);
  },
};

const onVoiceStateListener: ListenerDefinition = {
  event: "voiceStateUpdate",
  async handler(
    oldState: VoiceState,
    newState: VoiceState,
    services: ModuleServices,
  ) {
    await handleVoiceStateUpdate(oldState, newState, services);
  },
};

const onChannelDeleteListener: ListenerDefinition = {
  event: "channelDelete",
  async handler(
    channel: DMChannel | NonThreadGuildBasedChannel,
    services: ModuleServices,
  ) {
    if (channel.type === ChannelType.GuildCategory) {
      const mappings = await listVoiceRoleMappings(services, channel.guildId);
      for (const mapping of mappings) {
        if (mapping.categoryId === channel.id) {
          await deleteVoiceRoleMapping(
            services,
            channel.guildId,
            mapping.channelId,
          );
        }
      }
      return;
    }
    if (
      channel.type !== ChannelType.GuildVoice &&
      channel.type !== ChannelType.GuildStageVoice
    ) {
      return;
    }
    const existing = await getVoiceRoleMapping(
      services,
      channel.guildId,
      channel.id,
    );
    if (existing) {
      await deleteVoiceRoleMapping(services, channel.guildId, channel.id);
    }
  },
};

const voiceRolesModule: ModuleDefinition = defineModule({
  name: "voiceroles",
  displayName: "Voice Roles",
  emoji: "🔊",
  description:
    "Per voice and stage channel roles with optional category mapping and grace periods",
  version: "2.0.0",
  config: VoiceRolesConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      return services.db.roles.voiceRole.listSessionsForUser(
        guildId,
        userId,
      );
    },
    async deleteUserData(services, guildId, userId) {
      const result =
        await services.db.roles.voiceRole.deleteSessionsForUser(
          guildId,
          userId,
        );
      return { deleted: result.count };
    },
  },
  commands: [voiceRolesCommand],
  components: [voiceRolesListComponent],
  listeners: [onVoiceStateListener, onChannelDeleteListener],
  tasks: [
    {
      name: "grace-expiry",
      cron: "*/1 * * * *",
      async handler(services: ModuleServices) {
        await expireVoiceGraceSessions(services);
      },
    },
    {
      name: "reconcile",
      cron: "*/10 * * * *",
      async handler(services: ModuleServices) {
        await reconcileVoiceSessions(services);
      },
    },
  ],
  async onUnload(services) {
    clearGraceExpiryTimers();
    services.observability.logger.info("[voiceroles] Module unloaded");
  },
});

export default voiceRolesModule;
