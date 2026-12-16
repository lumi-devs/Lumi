import {
  type CommandDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { hasPermitAccess, roleIdsFrom } from "@lumi/permits";
import {
  ephemeralCard,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
} from "@lumi/ui";
import {
  type Message,
  PermissionFlagsBits,
  type Role,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import {
  isTrusted,
  readModuleConfig,
  securityCard,
  sendSecurityLog,
} from "../../shared/security.js";
import { getSecurityConfig } from "../../shared/security-config.js";

const ModuleName = "main-roles";
const RolesKey = "roles";

export const MainRolesConfigSchema = z.object({
  maxRoles: z.number().int().min(1).max(50).default(25),
  stripEveryoneDangerousPerms: z.boolean().default(true),
  blockMainRoleMentions: z.boolean().default(true),
});

export const DangerousPermissions =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.ManageWebhooks |
  PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.KickMembers |
  PermissionFlagsBits.ModerateMembers;

export async function getMainRoleIds(
  services: ModuleServices,
  guildId: string,
): Promise<string[]> {
  const stored = await services.data.guild(guildId).get<unknown>(RolesKey);
  if (!Array.isArray(stored)) return [];
  return stored.filter((id): id is string => typeof id === "string");
}

export async function setMainRoleIds(
  services: ModuleServices,
  guildId: string,
  roleIds: readonly string[],
): Promise<void> {
  await services.data.guild(guildId).set(RolesKey, [...new Set(roleIds)]);
}

const MainRoleSubcommandHandlers: Record<
  string,
  (
    interaction: Parameters<CommandDefinition["execute"]>[0],
    services: ModuleServices,
    guild: NonNullable<Parameters<CommandDefinition["execute"]>[0]["guild"]>,
  ) => Promise<void>
> = {
  add: async (interaction, services, guild) => {
    const role = interaction.options.getRole("role", true);
    const configResult = await readModuleConfig(
      services,
      guild.id,
      ModuleName,
      MainRolesConfigSchema,
      ModuleName,
    );
    const maxRoles = configResult.ok ? configResult.config.maxRoles : 25;
    const current = await getMainRoleIds(services, guild.id);
    if (current.includes(role.id)) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("Already protected", [
            { label: "Role", value: `<@&${role.id}> is already a Main Role.` },
          ]),
        ),
      );
      return;
    }
    if (current.length >= maxRoles) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Limit reached", [
            {
              label: "Why",
              value: `Maximum of ${maxRoles} Main Roles reached.`,
            },
          ]),
        ),
      );
      return;
    }
    await setMainRoleIds(services, guild.id, [...current, role.id]);
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Main Role Added", [
          { label: "Role", value: `<@&${role.id}>` },
          { label: "Total", value: `${current.length + 1}/${maxRoles}` },
        ]),
      ),
    );
  },
  remove: async (interaction, services, guild) => {
    const role = interaction.options.getRole("role", true);
    const current = await getMainRoleIds(services, guild.id);
    if (!current.includes(role.id)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Not protected", [
            { label: "Role", value: `<@&${role.id}> is not a Main Role.` },
          ]),
        ),
      );
      return;
    }
    await setMainRoleIds(
      services,
      guild.id,
      current.filter((id) => id !== role.id),
    );
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Main Role Removed", [
          { label: "Role", value: `<@&${role.id}>` },
        ]),
      ),
    );
  },
  show: async (interaction, services, guild) => {
    const current = await getMainRoleIds(services, guild.id);
    if (current.length === 0) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("Main Roles", [
            {
              label: "Protected",
              value: "No Main Roles are configured in this server.",
            },
          ]),
        ),
      );
      return;
    }
    await interaction.reply(
      ephemeralCard(
        makeInfoCard(`Main Roles (${current.length})`, [
          {
            label: "Protected roles",
            value: current.map((id) => `<@&${id}>`).join("\n"),
          },
        ]),
      ),
    );
  },
  reset: async (interaction, services, guild) => {
    const current = await getMainRoleIds(services, guild.id);
    await services.data.guild(guild.id).delete(RolesKey);
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Main Roles Reset", [
          {
            label: "Cleared",
            value: `${current.length} Main Role(s) removed.`,
          },
        ]),
      ),
    );
  },
};

const mainRoleCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("mainrole")
    .setDescription("Protect critical roles from permission abuse and pings")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Register a role as a protected Main Role")
        .addRoleOption((opt) =>
          opt.setName("role").setDescription("Role to protect").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a role from Main Role protection")
        .addRoleOption((opt) =>
          opt.setName("role").setDescription("Role to remove").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName("show").setDescription("List all protected Main Roles"),
    )
    .addSubcommand((sub) =>
      sub.setName("reset").setDescription("Clear all protected Main Roles"),
    ),
  guildOnly: true,
  requiredPermit: "admin.config",
  userPermissions: [PermissionFlagsBits.Administrator],
  botPermissions: [
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageMessages,
  ],
  async execute(interaction, services) {
    const guild = interaction.guild;
    if (!guild) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", "Main Roles only work inside a server."),
        ),
      );
      return;
    }
    const handler = MainRoleSubcommandHandlers[interaction.options.getSubcommand()];
    if (handler) {
      await handler(interaction, services, guild);
    }
  },
};

const onRoleUpdate: ListenerDefinition = {
  event: "roleUpdate",
  async handler(oldRole: Role, newRole: Role, services: ModuleServices) {
    const guild = newRole.guild;
    if (!services.modules.isEnabled(guild.id, ModuleName)) return;

    const configResult = await readModuleConfig(
      services,
      guild.id,
      ModuleName,
      MainRolesConfigSchema,
      ModuleName,
    );
    if (!configResult.ok) return;
    const config = configResult.config;

    const mainRoleIds = await getMainRoleIds(services, guild.id);
    const isProtected =
      mainRoleIds.includes(newRole.id) ||
      (config.stripEveryoneDangerousPerms && newRole.id === guild.id);
    if (!isProtected) return;

    const added = newRole.permissions.bitfield & ~oldRole.permissions.bitfield;
    const addedDangerous = added & DangerousPermissions;
    if (addedDangerous === 0n) return;

    const strippedBits = newRole.permissions.bitfield & ~addedDangerous;
    await newRole
      .setPermissions(
        strippedBits,
        "Main Roles protection: stripped dangerous permissions",
      )
      .catch((error: unknown) => {
        services.observability?.logger?.warn?.(
          "[main-roles] failed to strip dangerous permissions",
          { guildId: guild.id, roleId: newRole.id, error },
        );
      });

    await sendSecurityLog(
      services,
      guild.id,
      securityCard(
        "Main Role Protected",
        [
          {
            rows: [
              { label: "Role", value: `<@&${newRole.id}>` },
              {
                label: "Action",
                value: "Stripped newly added dangerous permissions",
              },
            ],
          },
        ],
        { accent: "warning", footer: `Role ID ${newRole.id}` },
      ),
    );
  },
};

const onMessageCreate: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.guild || message.author.bot) return;
    const guild = message.guild;
    if (!services.modules.isEnabled(guild.id, ModuleName)) return;

    const configResult = await readModuleConfig(
      services,
      guild.id,
      ModuleName,
      MainRolesConfigSchema,
      ModuleName,
    );
    if (!configResult.ok || !configResult.config.blockMainRoleMentions) return;

    const mainRoleIds = await getMainRoleIds(services, guild.id);
    if (mainRoleIds.length === 0) return;

    const mentionedProtected = mainRoleIds.filter((id) =>
      message.mentions.roles.has(id),
    );
    if (mentionedProtected.length === 0) return;

    if (message.author.id === guild.ownerId) return;
    const security = await getSecurityConfig(services, guild.id);
    if (
      security &&
      message.member &&
      isTrusted(message.member, guild, security)
    ) {
      return;
    }
    if (message.member) {
      const allowed = await hasPermitAccess(
        services,
        {
          guildId: guild.id,
          userId: message.author.id,
          roleIds: roleIdsFrom(message.member, guild.id),
          guildOwnerId: guild.ownerId,
        },
        "admin.config",
        { memberPermissions: message.member.permissions },
      );
      if (allowed) return;
    }

    await message.delete().catch(() => undefined);
    await sendSecurityLog(
      services,
      guild.id,
      securityCard(
        "Main Role Mention Blocked",
        [
          {
            rows: [
              { label: "User", value: `<@${message.author.id}>` },
              { label: "Channel", value: `<#${message.channelId}>` },
              {
                label: "Roles",
                value: mentionedProtected.map((id) => `<@&${id}>`).join(", "),
              },
            ],
          },
        ],
        { accent: "warning", footer: `User ID ${message.author.id}` },
      ),
    );
  },
};

const mainRolesModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Main Roles",
  emoji: "🛡️",
  description:
    "Protect critical server roles from dangerous permission escalation and mention spam",
  version: "1.0.0",
  config: MainRolesConfigSchema,
  commands: [mainRoleCommand],
  listeners: [onRoleUpdate, onMessageCreate],
  permitNodes: ["admin.config"],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default mainRolesModule;
