import type { ModuleServices } from "@lumi/module-kit";
import {
  type CardSection,
  ephemeralCard,
  formatTimestamp,
  makeEmptyCard,
  makeErrorCard,
  makeSuccessCard,
} from "@lumi/ui";
import type { ChatInputCommandInteraction } from "discord.js";
import type { RoleMenusConfig } from "../config.js";
import {
  missingChannelCard,
  postRoleMenu,
  postSuccessCard,
  refreshRoleMenuMessage,
} from "../posting.js";
import type { GroupRecord } from "../service.js";
import { type RoleMenuStyle, roleMenuListCard } from "../ui.js";
import { commandPrefix, groupSummary } from "./shared.js";

export async function postGroup(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  group: GroupRecord,
  config: RoleMenusConfig,
): Promise<void> {
  const style: RoleMenuStyle =
    interaction.options.getString("style") === "select" ? "select" : "buttons";
  const requestedChannel = interaction.options.getChannel("channel");
  const channelRef = requestedChannel ?? interaction.channel;
  const channel = channelRef
    ? (interaction.guild!.channels.cache.get(channelRef.id) ??
      (await interaction
        .guild!.channels.fetch(channelRef.id)
        .catch(() => null)))
    : null;
  if (!channel?.isSendable()) {
    await interaction.reply(ephemeralCard(missingChannelCard()));
    return;
  }
  if (group.options.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeEmptyCard(
          `🎭 ${group.name}`,
          "This menu has no roles yet, so there is nothing for members to pick.",
          "Add roles with `/role-menu add-option` first.",
        ),
      ),
    );
    return;
  }
  if (group.options.length > config.maxOptionsPerGroup) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Too many options", [
          {
            label: "This menu",
            value: `${group.options.length} options`,
          },
          {
            label: "Server limit",
            value: `${config.maxOptionsPerGroup} options`,
          },
          {
            label: "Next",
            value: "Remove options with `/role-menu remove-option`.",
          },
        ]),
      ),
    );
    return;
  }

  const result = await postRoleMenu(
    services,
    interaction.guild!,
    group,
    group.options,
    style,
    channel,
  );
  if ("error" in result) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Could not post the menu", [
          { label: "Why", value: result.error },
          {
            label: "Next",
            value:
              "Check my **Send Messages** permission in that channel, then try again.",
          },
        ]),
      ),
    );
    return;
  }

  await interaction.reply(
    ephemeralCard(
      postSuccessCard(
        group,
        style,
        result.channelId,
        result.messageId,
        group.guildId,
        group.options.length,
      ),
    ),
  );
}

export async function refreshGroup(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  group: GroupRecord,
): Promise<void> {
  const messages = await services.db.roleMenus.listGroupMessages(group.id);
  if (messages.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeEmptyCard(
          `🎭 ${group.name}`,
          "This menu has not been posted in any channel.",
          "Publish it with `/role-menu post`.",
        ),
      ),
    );
    return;
  }

  let refreshed = 0;
  let deleted = 0;
  let skipped = 0;
  for (const message of messages) {
    const outcome = await refreshRoleMenuMessage(
      services,
      group,
      group.options,
      message,
    );
    if (outcome === "refreshed") refreshed += 1;
    else if (outcome === "deleted") deleted += 1;
    else skipped += 1;
  }

  const tempRoles = await services.db.roleMenus
    .listGroupTempRoles(group.id)
    .catch(() => []);

  const sections: CardSection[] = [
    {
      label: "Posted menus",
      rows: [
        { label: "Refreshed", value: `${refreshed} of ${messages.length}` },
        ...(deleted > 0
          ? [{ label: "Removed", value: `${deleted} message no longer exists` }]
          : []),
        ...(skipped > 0
          ? [
              {
                label: "Skipped",
                value: `${skipped} without options`,
              },
            ]
          : []),
      ],
    },
    {
      label: "Temporary roles",
      rows:
        group.tempDurationSeconds && group.tempDurationSeconds > 0
          ? tempRoles.length > 0
            ? tempRoles
                .slice(0, 4)
                .map(
                  (entry) =>
                    `• <@${entry.userId}> — <@&${entry.roleId}> · expires ${formatTimestamp(entry.expiresAt, "R")}`,
                )
            : ["None active."]
          : ["Off · roles stay until removed"],
    },
  ];

  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(`🎭 ${group.name}`, sections, {
        subtitle: "Posted menus refreshed",
        footer: "Members keep their roles; only the message layout changed.",
      }),
    ),
  );
}

export async function listGroups(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const groups = await services.db.roleMenus.listGroups(
    interaction.guildId!,
  );
  const prefix = await commandPrefix(
    interaction,
    services,
    interaction.guildId!,
  );

  if (groups.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeEmptyCard(
          "No role menus yet",
          "Nothing has been created in this server.",
          `Create one with \`${prefix}role-menu create\`.`,
        ),
      ),
    );
    return;
  }

  const lines = groups.map((group) => groupSummary(group));
  await interaction.reply(ephemeralCard(roleMenuListCard(lines, prefix)));
}
