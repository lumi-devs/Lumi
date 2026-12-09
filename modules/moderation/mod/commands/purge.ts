import type { CommandDefinition } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { ephemeralCard, makeEmptyCard, makeSuccessCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";

export const purgeDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("purge")
    .setDescription("Delete messages")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addIntegerOption((o) =>
      o
        .setName("amount")
        .setDescription("Number of messages (1-100)")
        .setMinValue(1)
        .setMaxValue(100)
        .setRequired(true),
    )
    .addUserOption((o) =>
      o
        .setName("user")
        .setDescription("Only delete from this user")
        .setRequired(false),
    )
    .addStringOption((o) =>
      o
        .setName("contains")
        .setDescription("Only delete messages containing this text")
        .setRequired(false),
    )
    .addBooleanOption((o) =>
      o
        .setName("links")
        .setDescription("Only delete messages with links")
        .setRequired(false),
    )
    .addBooleanOption((o) =>
      o
        .setName("bots")
        .setDescription("Only delete bot messages")
        .setRequired(false),
    ),
  requiredPermit: "mod.purge",
  botPermissions: [PermissionFlagsBits.ManageMessages],
  async execute(interaction) {
    const amount = interaction.options.getInteger("amount", true);
    const channel = interaction.channel!;

    if (!channel.isTextBased() || channel.isDMBased()) {
      await replyError(
        interaction,
        "Invalid channel",
        "Can only purge in text channels",
      );
      return;
    }

    const user = interaction.options.getUser("user");
    const contains = interaction.options.getString("contains");
    const links = interaction.options.getBoolean("links");
    const bots = interaction.options.getBoolean("bots");

    try {
      const messages = await channel.messages.fetch({ limit: amount });
      let toDelete = messages.filter((m) => !m.pinned);

      if (user) toDelete = toDelete.filter((m) => m.author.id === user.id);
      if (contains)
        toDelete = toDelete.filter((m) => m.content.includes(contains));
      if (links)
        toDelete = toDelete.filter((m) => m.content.match(/https?:\/\//));
      if (bots) toDelete = toDelete.filter((m) => m.author.bot);

      if (toDelete.size === 0) {
        await interaction.reply(
          ephemeralCard(
            makeEmptyCard(
              "Nothing to delete",
              "No messages matched those filters.",
              "Loosen the filters or delete messages individually.",
            ),
          ),
        );
        return;
      }

      const deleted = await channel.bulkDelete(toDelete, true);

      if (deleted.size === 0) {
        await interaction.reply(
          ephemeralCard(
            makeEmptyCard(
              "Nothing deleted",
              "No messages were deleted. Matched messages may be older than 14 days.",
              "Purge fewer messages, or delete older ones individually.",
            ),
          ),
        );
        return;
      }

      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Messages purged", [
            {
              rows: [
                {
                  label: "Deleted",
                  value: `${deleted.size} message${deleted.size === 1 ? "" : "s"}`,
                },
                { label: "Channel", value: `<#${channel.id}>` },
              ],
            },
          ]),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Purge failed", errorMessage(e));
    }
  },
};
