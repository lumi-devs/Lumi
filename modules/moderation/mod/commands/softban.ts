import type { CommandDefinition } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { ephemeralCard, makeSuccessCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import {
  getCaseLink,
  getReason,
  recordCase,
  resolveModerationTarget,
} from "../helpers.js";
import { reasonAutocomplete } from "../reasons.js";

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
  botPermissions: [PermissionFlagsBits.BanMembers],
  autocomplete: reasonAutocomplete,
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
    } catch (e) {
      await replyError(interaction, "Softban failed", errorMessage(e));
      return;
    }

    let unbanError: unknown = null;
    try {
      await guild.bans.remove(target.id, `Softban: ${reason}`);
    } catch (error) {
      unbanError = error;
    }

    const recorded = await recordCase(services, {
      guildId: guild.id,
      action: unbanError === null ? "softban" : "ban",
      targetId: target.id,
      moderatorId: interaction.user.id,
      reason:
        unbanError === null ? reason : `Softban (unban failed): ${reason}`,
      ...getCaseLink(interaction),
      ...(unbanError === null
        ? {}
        : { metadata: { softbanUnbanFailed: true } }),
    });

    if (unbanError !== null) {
      const caseNote = recorded.ok ? "" : " The case was not recorded.";
      await replyError(
        interaction,
        "Partial softban",
        `${target.tag} was banned, but the automatic unban failed.${caseNote}`,
      );
      return;
    }

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Member softbanned", [
          {
            rows: [
              { label: "User", value: target.tag },
              { label: "Reason", value: reason },
              ...(recorded.ok
                ? []
                : [{ label: "Case", value: "Not recorded" }]),
            ],
          },
        ], {
          footer: recorded.ok
            ? undefined
            : "Check the bot logs for the case write error",
        }),
      ),
    );
  },
};
