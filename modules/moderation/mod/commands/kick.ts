import { errorMessage } from "@lumi/foundation";
import type { CommandDefinition } from "@lumi/module-kit";
import { ephemeralCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import {
  actionCard,
  getCaseLink,
  getReason,
  getTargets,
  resolveActor,
  validateModerationMember,
} from "../helpers.js";

export const kickDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("kick")
    .setDescription("Kick a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to kick").setRequired(false),
    )
    .addStringOption((o) =>
      o
        .setName("users")
        .setDescription("Additional user IDs")
        .setRequired(false),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason for kick")
        .setMaxLength(512)
        .setRequired(false)
        .setAutocomplete(true),
    ),
  requiredPermit: "mod.kick",
  async execute(interaction, services) {
    const guild = interaction.guild!;
    const config = await getModerationConfig(services, guild.id);
    const actor = await resolveActor(interaction);
    if (!actor) {
      await replyError(
        interaction,
        "Cannot verify roles",
        "I could not verify your server roles. Try again.",
      );
      return;
    }
    const targets = await getTargets(interaction, config.maxTargets);
    if (targets.length === 0) {
      await replyError(
        interaction,
        "No targets",
        "Specify at least one user to kick",
      );
      return;
    }

    const reason = getReason(interaction);

    const lines: string[] = [];
    let failures = 0;

    for (const target of targets) {
      try {
        const check = await validateModerationMember({
          guild,
          actor,
          targetId: target.id,
          botId: interaction.client.user?.id,
          config,
          requireMember: true,
          checkImmune: true,
          botCheck: "kickable",
        });
        if (!check.ok || !check.member) {
          failures++;
          lines.push(
            `❌ ${target.tag} — ${check.ok ? "not in this server" : check.shortReason}`,
          );
          continue;
        }
        await check.member.kick(reason);

        await services.helpers.moderation.create({
          guildId: guild.id,
          kind: "kick",
          targetId: target.id,
          moderatorId: interaction.user.id,
          reason,
          ...getCaseLink(interaction),
        });

        lines.push(`✅ ${target.tag} (\`${target.id}\`)`);
      } catch (e) {
        failures++;
        lines.push(`❌ ${target.tag} (\`${target.id}\`) — ${errorMessage(e)}`);
      }
    }

    await interaction.reply(
      ephemeralCard(actionCard("Kicked", lines, failures, targets.length)),
    );
  },
};
