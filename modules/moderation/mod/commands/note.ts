import type { CommandDefinition } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { ephemeralCard, makeSuccessCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import { getCaseLink, recordCase, resolveModerationTarget } from "../helpers.js";

export const noteDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("note")
    .setDescription("Add a note to a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to note").setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("note")
        .setDescription("Note content")
        .setRequired(true)
        .setMaxLength(1000),
    )
    .addStringOption((o) =>
      o
        .setName("message_id")
        .setDescription("Message ID to link to this note")
        .setRequired(false),
    ),
  requiredPermit: "mod.note",
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const note = interaction.options.getString("note", true);
    const guild = interaction.guild!;

    try {
      const config = await getModerationConfig(services, guild.id);
      const resolved = await resolveModerationTarget(interaction, {
        target,
        config,
        action: "note",
        requireMember: false,
        checkImmune: true,
      });
      if (!resolved.ok) return;

      const recorded = await recordCase(services, {
        guildId: guild.id,
        action: "note",
        targetId: target.id,
        moderatorId: interaction.user.id,
        reason: note,
        ...getCaseLink(interaction),
        metadata: { type: "note" },
      });
      if (!recorded.ok) {
        await replyError(
          interaction,
          "Note failed",
          `The note could not be recorded: ${recorded.error}`,
        );
        return;
      }

      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Note added", [
            {
              rows: [
                { label: "User", value: target.tag },
                { label: "Note", value: note },
              ],
            },
          ]),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Note failed", errorMessage(e));
    }
  },
};
