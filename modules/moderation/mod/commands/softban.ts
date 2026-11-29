import { errorMessage } from "@lumi/foundation";
import type { CommandDefinition } from "@lumi/module-kit";
import { ephemeralCard, makeSuccessCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import {
  getCaseLink,
  getReason,
  resolveModerationTarget,
} from "../helpers.js";

export const softbanDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("softban")
    .setDescription("Softban a user (ban + immediate unban)")
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to softban").setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason")
        .setMaxLength(512)
        .setRequired(false)
        .setAutocomplete(true),
    ),
  requiredPermit: "mod.ban",
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    try {
      const config = await getModerationConfig(services, guild.id);
      const resolved = await resolveModerationTarget(interaction, {
        target,
        config,
        action: "softban",
        requireMember: false,
        checkImmune: true,
        botCheck: "bannable",
      });
      if (!resolved.ok) return;

      await guild.members.ban(target, { reason, deleteMessageSeconds: 86400 });

      try {
        await guild.bans.remove(target.id, `Softban: ${reason}`);
      } catch (unbanError) {
        await services.helpers.moderation
          .create({
            guildId: guild.id,
            kind: "ban",
            targetId: target.id,
            moderatorId: interaction.user.id,
            reason: `Softban (unban failed): ${reason}`,
            ...getCaseLink(interaction),
            metadata: { softbanUnbanFailed: true },
          })
          .catch(() => undefined);

        await replyError(
          interaction,
          "Partial softban",
          `${target.tag} (\`${target.id}\`) was banned, but the automatic unban failed: ${errorMessage(unbanError)}`,
        );
        return;
      }

      await services.helpers.moderation.create({
        guildId: guild.id,
        kind: "softban",
        targetId: target.id,
        moderatorId: interaction.user.id,
        reason,
        ...getCaseLink(interaction),
      });

      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Softbanned", [
            `**User**\n${target.tag} (\`${target.id}\`)`,
            `**Reason**\n${reason}`,
          ]),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Softban failed", errorMessage(e));
    }
  },
};
