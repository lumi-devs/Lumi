import type { ModuleServices } from "@lumi/module-kit";
import {
  confirmCard,
  createActionButton,
  ephemeralCard,
  makeErrorCard,
  makeWarningCard,
  row,
} from "@lumi/ui";
import { ButtonStyle, type ChatInputCommandInteraction } from "discord.js";
import type { RoleMenusConfig } from "../config.js";
import { RoleMenuIds } from "../ids.js";
import { deleteRoleMenuMessage } from "../posting.js";
import { deleteReactionMenusForDeletedGroup } from "../reaction-menu.js";
import { formatTempDuration, type RoleMenuMode } from "../selection.js";
import { type GroupRecord, invalidateGroupCache } from "../service.js";
import { menuSummaryCard } from "../ui.js";
import {
  commandPrefix,
  normalizeMax,
  normalizeTemp,
  validationForMax,
  validationForTemp,
} from "./shared.js";

export async function createGroup(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  config: RoleMenusConfig,
): Promise<void> {
  const guildId = interaction.guildId!;
  const prefix = await commandPrefix(interaction, services, guildId);
  const name = interaction.options.getString("name", true).trim();
  if (name.length === 0) {
    await interaction.reply(
      ephemeralCard(makeErrorCard("Invalid name", "The name cannot be empty.")),
    );
    return;
  }

  const mode = (interaction.options.getString("mode") ??
    config.defaultMode) as RoleMenuMode;
  const requireOne =
    interaction.options.getBoolean("require_one") ?? config.defaultRequireOne;
  const autoToggle =
    interaction.options.getBoolean("auto_toggle") ?? config.defaultAutoToggle;
  const maxSelections = normalizeMax(
    interaction.options.getInteger("max_selections"),
    config.defaultMaxSelections,
  );
  const tempDurationSeconds = normalizeTemp(
    interaction.options.getInteger("temp_seconds"),
    config.defaultTempDurationSeconds,
  );

  const maxProblem = validationForMax(maxSelections);
  const tempProblem = validationForTemp(tempDurationSeconds);
  if (maxProblem || tempProblem) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Invalid settings", maxProblem ?? tempProblem!),
      ),
    );
    return;
  }

  const existing = await services.db.roleMenus.findGroupNameConflict(
    guildId,
    name,
  );
  if (existing) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Name already used",
          `A role menu named **${name}** already exists.`,
        ),
      ),
    );
    return;
  }

  let group: { name: string };
  try {
    group = await services.db.roleMenus.createGroup({
      guildId,
      name,
      description: interaction.options.getString("description"),
      mode,
      requireOne,
      autoToggle,
      maxSelections,
      tempDurationSeconds,
    });
  } catch (error) {
    services.observability?.logger?.warn?.("role menu create failed", {
      guildId,
      name,
      error,
    });
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Could not create the menu",
          "I could not create that role menu. The name may already be in use.",
        ),
      ),
    );
    return;
  }

  await interaction.reply(
    ephemeralCard(
      menuSummaryCard(
        {
          id: "",
          guildId,
          name: group.name,
          description: interaction.options.getString("description"),
          mode,
          requireOne,
          autoToggle,
          maxSelections,
          tempDurationSeconds,
        },
        [],
        `🎭 ${group.name}`,
        {
          accent: "success",
          subtitle: "Role menu created",
          footer: `Add roles with ${prefix}role-menu add-option, then publish with ${prefix}role-menu post.`,
        },
      ),
    ),
  );
}

export async function editGroup(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  group: GroupRecord,
): Promise<void> {
  const data: Record<string, unknown> = {};
  const newName = interaction.options.getString("new_name");
  if (newName !== null) {
    const name = newName.trim();
    if (name.length === 0) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Invalid name", "The name cannot be empty."),
        ),
      );
      return;
    }
    const existing = await services.db.roleMenus.findGroupNameConflict(
      group.guildId,
      name,
      group.id,
    );
    if (existing) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Name already used",
            `A role menu named **${name}** already exists.`,
          ),
        ),
      );
      return;
    }
    data.name = name;
  }

  const description = interaction.options.getString("description");
  if (description !== null) {
    data.description =
      description.trim().length > 0 ? description.trim() : null;
  }
  const mode = interaction.options.getString("mode");
  if (mode !== null) data.mode = mode;
  const requireOne = interaction.options.getBoolean("require_one");
  if (requireOne !== null) data.requireOne = requireOne;
  const autoToggle = interaction.options.getBoolean("auto_toggle");
  if (autoToggle !== null) data.autoToggle = autoToggle;

  const rawMax = interaction.options.getInteger("max_selections");
  if (rawMax !== null) {
    const maxSelections = rawMax > 0 ? rawMax : null;
    const maxProblem = validationForMax(maxSelections);
    if (maxProblem) {
      await interaction.reply(
        ephemeralCard(makeErrorCard("Invalid settings", maxProblem)),
      );
      return;
    }
    data.maxSelections = maxSelections;
  }

  const rawTemp = interaction.options.getInteger("temp_seconds");
  if (rawTemp !== null) {
    const tempDurationSeconds = rawTemp > 0 ? rawTemp : null;
    const tempProblem = validationForTemp(tempDurationSeconds);
    if (tempProblem) {
      await interaction.reply(
        ephemeralCard(makeErrorCard("Invalid settings", tempProblem)),
      );
      return;
    }
    data.tempDurationSeconds = tempDurationSeconds;
  }

  if (Object.keys(data).length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeWarningCard(
          "No changes",
          "Provide at least one setting to update.",
        ),
      ),
    );
    return;
  }

  const updated = await services.db.roleMenus.updateGroup(group.id, data);
  await invalidateGroupCache(services, group.guildId, group.id);
  const prefix = await commandPrefix(
    interaction,
    services,
    group.guildId,
  );
  const tempRoles = await services.db.roleMenus
    .listGroupTempRoles(group.id)
    .catch(() => []);
  await interaction.reply(
    ephemeralCard(
      menuSummaryCard(updated, group.options, `🎭 ${updated.name}`, {
        accent: "success",
        subtitle: "Role menu settings updated",
        tempRoles,
        footer: `Run ${prefix}role-menu refresh to update posted menus.`,
        actions: [
          row(
            createActionButton({
              customId: RoleMenuIds.preview(group.id),
              label: "Preview",
              style: ButtonStyle.Secondary,
            }),
          ),
        ],
      }),
    ),
  );
}

export interface GroupDeleteResult {
  readonly messages: number;
  readonly tempRoles: number;
}

export async function performGroupDelete(
  services: ModuleServices,
  group: GroupRecord,
): Promise<GroupDeleteResult> {
  const messages = await services.db.roleMenus.listGroupMessageLocations(
    group.id,
  );
  for (const message of messages) {
    await deleteRoleMenuMessage(services, message);
  }
  const tempRoles = await services.db.roleMenus
    .listGroupTempRoles(group.id)
    .catch(() => []);
  const roleIds = group.options.map((option) => option.roleId);
  if (roleIds.length > 0) {
    await services.db.roleMenus
      .deleteTempRolesForRoleIds(group.guildId, roleIds)
      .catch(() => undefined);
  }
  await deleteReactionMenusForDeletedGroup(
    services,
    group.guildId,
    group.id,
  ).catch(() => 0);
  await services.db.roleMenus.deleteGroup(group.id);
  await invalidateGroupCache(services, group.guildId, group.id);
  return { messages: messages.length, tempRoles: tempRoles.length };
}

export async function deleteGroup(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  group: GroupRecord,
): Promise<void> {
  const messages = await services.db.roleMenus
    .listGroupMessageLocations(group.id)
    .catch(() => []);
  const tempRoles = await services.db.roleMenus
    .listGroupTempRoles(group.id)
    .catch(() => []);

  await interaction.reply(
    ephemeralCard(
      confirmCard(
        "Delete this role menu?",
        [
          {
            label: "Menu",
            rows: [
              { label: "Name", value: group.name },
              {
                label: "Roles",
                value: `${group.options.length} option${group.options.length === 1 ? "" : "s"}`,
              },
              {
                label: "Posted menus",
                value: `${messages.length} message${messages.length === 1 ? "" : "s"} will be removed`,
              },
              {
                label: "Temporary roles",
                value:
                  tempRoles.length > 0
                    ? `${tempRoles.length} active holder${tempRoles.length === 1 ? "" : "s"} lose the role`
                    : "None active",
              },
              { label: "Temporary setting", value: formatTempDuration(group.tempDurationSeconds) },
            ],
          },
          {
            rows: [
              "-# Removed roles are taken back from members on the next sweep.",
            ],
          },
        ],
        {
          confirmId: RoleMenuIds.deleteConfirm(group.id),
          cancelId: RoleMenuIds.deleteCancel(group.id),
          danger: true,
          confirmLabel: "Delete menu",
          cancelLabel: "Cancel",
        },
      ),
    ),
  );
}
