import type { ModuleServices } from "@lumi/module-kit";
import { ephemeralCard, makeErrorCard, makeSuccessCard } from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
} from "discord.js";
import {
  botMember,
  canActorManageGuildRole,
  resolveActorMember,
} from "../../../shared/roles.js";
import type { RoleMenusConfig } from "../config.js";
import { pruneReactionBindingForRole } from "../reaction-menu.js";
import { type GroupRecord, invalidateGroupCache } from "../service.js";
import { commandPrefix } from "./shared.js";

export async function addOption(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  group: GroupRecord,
  config: RoleMenusConfig,
): Promise<void> {
  if (group.options.length >= config.maxOptionsPerGroup) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Option limit reached",
          `This server allows at most ${config.maxOptionsPerGroup} options per group.`,
        ),
      ),
    );
    return;
  }

  const role = interaction.options.getRole("role", true);
  if (role.id === interaction.guildId) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "That role cannot be an option",
          "The @everyone role cannot be a menu option.",
        ),
      ),
    );
    return;
  }
  if (role.managed) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Managed role",
          "Integration-managed roles cannot be assigned by role menus.",
        ),
      ),
    );
    return;
  }
  const guild = interaction.guild;
  const me = guild ? await botMember(guild) : null;
  if (!guild || !me) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Unavailable", "I cannot inspect my server member."),
      ),
    );
    return;
  }
  if (role.position >= me.roles.highest.position) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Role too high",
          "That role is above or equal to my highest role.",
        ),
      ),
    );
    return;
  }
  const actor = await resolveActorMember(
    guild,
    interaction.user.id,
    interaction.member,
  );
  const actorDecision = canActorManageGuildRole(guild, actor, role);
  if (!actorDecision.allowed) {
    await interaction.reply(
      ephemeralCard(makeErrorCard("Role too high", actorDecision.reason)),
    );
    return;
  }
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Missing permissions",
          "I need the **Manage Roles** permission to assign menu roles.",
        ),
      ),
    );
    return;
  }

  const existing = group.options.find((option) => option.roleId === role.id);
  if (existing) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Already added",
          `That role is already an option in **${group.name}**.`,
        ),
      ),
    );
    return;
  }

  const label = interaction.options.getString("label")?.trim() || role.name;
  const emoji = interaction.options.getString("emoji")?.trim() || null;
  const description =
    interaction.options.getString("description")?.trim() || null;
  const position =
    group.options.reduce(
      (highest, option) => Math.max(highest, option.position),
      -1,
    ) + 1;

  await services.db.roleMenus.createOption({
    groupId: group.id,
    roleId: role.id,
    label: label.slice(0, 80),
    emoji,
    description,
    position,
  });
  await invalidateGroupCache(services, group.guildId, group.id);

  const prefix = await commandPrefix(interaction, services, group.guildId);
  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(`🎭 ${group.name}`, [
        {
          label: "Role",
          value: `<@&${role.id}>`,
        },
        { label: "Button label", value: label },
        { label: "Options now", value: `${group.options.length + 1}` },
        {
          label: "Next",
          value: `Run ${prefix}role-menu refresh to update posted menus.`,
        },
      ]),
    ),
  );
}

export async function removeOption(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  group: GroupRecord,
): Promise<void> {
  const role = interaction.options.getRole("role", true);
  const option = group.options.find((item) => item.roleId === role.id);
  if (!option) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Not found",
          `That role is not an option in **${group.name}**.`,
        ),
      ),
    );
    return;
  }

  await services.db.roleMenus.deleteOption(option.id);
  await invalidateGroupCache(services, group.guildId, group.id);
  await services.db.roleMenus
    .deleteTempRolesForRole(group.guildId, option.roleId)
    .catch(() => undefined);
  await pruneReactionBindingForRole(
    services,
    group.guildId,
    group.id,
    option.roleId,
  ).catch(() => undefined);

  const prefix = await commandPrefix(interaction, services, group.guildId);
  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(`🎭 ${group.name}`, [
        { label: "Removed", value: `<@&${role.id}>` },
        {
          label: "Options now",
          value: `${Math.max(0, group.options.length - 1)}`,
        },
        {
          label: "Temporary roles",
          value: "Holders of this role are cleared on the next sweep.",
        },
        {
          label: "Next",
          value: `Run ${prefix}role-menu refresh to update posted menus.`,
        },
      ]),
    ),
  );
}
