import {
  type ComponentHandlerDefinition,
  type ComponentInteraction,
  DefaultPrefix,
  type ModuleServices,
} from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import {
  ephemeralCard,
  makeEmptyCard,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import { MessageFlags } from "discord.js";
import { replyError } from "../../shared/replies.js";
import { performGroupDelete } from "./commands/groups.js";
import { renderRoleMenuListCard } from "./commands/posting.js";
import { PermitNode } from "./commands/shared.js";
import { RoleMenuCustomIdPrefix, RoleMenuIds } from "./ids.js";
import {
  applyRoleSelection,
  currentOptionRoleIds,
  fetchMember,
  findGroupById,
} from "./service.js";
import {
  type MenuOption,
  previewCard,
  selectionErrorCard,
  selectionResultCard,
  selectionSuccessCard,
} from "./ui.js";

const ModuleName = "role-menus";

async function allowedToManage(
  interaction: ComponentInteraction,
  services: ModuleServices,
): Promise<boolean> {
  const guild = interaction.guild;
  const guildId = interaction.guildId;
  if (!guild || !guildId) return false;
  const member = await guild.members
    .fetch(interaction.user.id)
    .catch(() => null);
  if (!member) return false;
  return hasPermitAccess(
    services,
    permitActorFromInteraction({
      guildId,
      guild,
      channelId: interaction.channelId,
      user: interaction.user,
      member,
    }),
    PermitNode,
    { memberPermissions: member.permissions },
  );
}

async function handleMenuManagement(
  interaction: ComponentInteraction,
  services: ModuleServices,
  kind: "preview" | "delete",
  groupId: string,
  confirmed: boolean,
): Promise<void> {
  if (!interaction.isButton()) return;
  if (!(await allowedToManage(interaction, services))) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("You cannot manage role menus", [
          {
            label: "Why",
            value: `You do not hold the \`${PermitNode}\` permit.`,
          },
          { label: "Next", value: "Ask an admin to do it for you." },
        ]),
      ),
    );
    return;
  }

  const group = await findGroupById(services, interaction.guildId!, groupId);
  if (!group) {
    await interaction.reply(
      ephemeralCard(
        makeEmptyCard(
          "This menu no longer exists",
          "It was deleted or renamed.",
          "Run `/role-menu list` to see what is left.",
        ),
      ),
    );
    return;
  }

  if (kind === "preview") {
    if (group.options.length === 0) {
      await interaction.reply(
        ephemeralCard(
          makeEmptyCard(
            `🎭 ${group.name}`,
            "This menu has no roles yet, so there is nothing to preview.",
            "Add roles with `/role-menu add-option`.",
          ),
        ),
      );
      return;
    }
    await interaction.reply(
      ephemeralCard(previewCard(group, group.options, "buttons")),
    );
    return;
  }

  if (!confirmed) {
    await interaction.update(
      ephemeralCard(
        makeWarningCard("Menu kept", [
          { label: "Group", value: group.name },
          { label: "Effect", value: "Nothing was deleted." },
        ]),
      ),
    );
    return;
  }

  await interaction.deferUpdate().catch(() => undefined);
  const result = await performGroupDelete(services, group);
  await interaction.editReply(
    ephemeralCard(
      makeSuccessCard("Role menu deleted", [
        { label: "Group", value: group.name },
        {
          label: "Posted messages",
          value:
            result.messages === 0
              ? "None were posted"
              : `${result.messages} removed`,
        },
        {
          label: "Temporary roles",
          value:
            result.tempRoles === 0
              ? "None active"
              : `${result.tempRoles} cleared`,
        },
      ]),
    ),
  );
}

async function handleComponent(
  interaction: ComponentInteraction,
  services: ModuleServices,
): Promise<void> {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
  const parsed = RoleMenuIds.parse(interaction.customId);
  if (!parsed) return;
  if (!interaction.guildId || !interaction.guild) {
    await replyError(
      interaction,
      "Server only",
      "Role menus only work inside a server.",
    );
    return;
  }
  if (!services.modules.isEnabled(interaction.guildId, ModuleName)) {
    await replyError(
      interaction,
      "Role menus are off",
      "An admin disabled the Role Menus module for this server.",
    );
    return;
  }

  if (parsed.kind === "preview" || parsed.kind === "delete") {
    if (interaction.user.id !== parsed.userId) {
      await replyError(
        interaction,
        "Not your menu",
        "Only the person who opened this control can use it.",
      );
      return;
    }
    if (parsed.kind === "preview") {
      await handleMenuManagement(
        interaction,
        services,
        "preview",
        parsed.groupId,
        false,
      );
      return;
    }
    await handleMenuManagement(
      interaction,
      services,
      "delete",
      parsed.groupId,
      parsed.confirmed,
    );
    return;
  }

  if (parsed.kind === "list") {
    if (!interaction.isButton()) return;
    if (interaction.user.id !== parsed.userId) {
      await replyError(
        interaction,
        "Not your menu",
        "Only the person who opened this list can page it.",
      );
      return;
    }
    await interaction.deferUpdate().catch(() => undefined);
    const stored = await services.config
      .get(interaction.guildId, "prefix")
      .catch(() => null);
    const prefix =
      typeof stored === "string" && stored.length > 0 ? stored : DefaultPrefix;
    const card = await renderRoleMenuListCard(
      services,
      interaction.guildId,
      parsed.userId,
      parsed.page,
      prefix,
    );
    await interaction.editReply(card);
    return;
  }

  const group = await findGroupById(
    services,
    interaction.guildId,
    parsed.groupId,
  );
  if (!group) {
    await replyError(
      interaction,
      "Menu missing",
      "This role menu no longer exists.",
    );
    return;
  }

  const options = group.options;
  let requested: string[];
  if (parsed.kind === "button") {
    if (!interaction.isButton()) return;
    const option = options.find((item) => item.id === parsed.optionId);
    if (!option) {
      await replyError(
        interaction,
        "Option missing",
        "That role option no longer exists. Ask staff to refresh the menu.",
      );
      return;
    }
    requested = [option.roleId];
  } else {
    if (!interaction.isStringSelectMenu()) return;
    const byId = new Map(options.map((option) => [option.id, option]));
    const selected = interaction.values
      .map((value) => byId.get(value))
      .filter((option): option is MenuOption => Boolean(option));
    if (selected.length !== interaction.values.length) {
      await replyError(
        interaction,
        "Option missing",
        "One or more options no longer exist. Ask staff to refresh the menu.",
      );
      return;
    }
    requested = selected.map((option) => option.roleId);
  }

  const member = await fetchMember(interaction.guild, interaction.user.id);
  if (!member) {
    await replyError(
      interaction,
      "Member missing",
      "I cannot find your member record in this server.",
    );
    return;
  }
  const kind = parsed.kind;
  const before = currentOptionRoleIds(member, options);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await applyRoleSelection(
    services,
    interaction.guild,
    member,
    group,
    options,
    requested,
    kind === "select" ? "replace" : "toggle",
  );

  if (!result.ok) {
    await interaction.editReply(selectionErrorCard(group, result.message));
    return;
  }

  if (kind === "select") {
    const held = new Set(before);
    for (const roleId of result.removedRoleIds) held.delete(roleId);
    for (const roleId of result.addedRoleIds) held.add(roleId);
    await interaction.editReply(
      selectionResultCard(group, options, [...held], result),
    );
    return;
  }

  await interaction.editReply(selectionSuccessCard(group, result));
}

export const roleMenuComponent: ComponentHandlerDefinition = {
  customIdPrefix: `${RoleMenuCustomIdPrefix}:`,
  async handler(interaction, services) {
    await handleComponent(interaction, services);
  },
};
