import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { cardMessage } from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import {
  actionCard,
  caseNotRecordedNote,
  getCaseLink,
  getReason,
  getTargets,
  recordCase,
  resolveActor,
  validateModerationMember,
} from "../helpers.js";
import { reasonAutocomplete } from "../reasons.js";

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
        .setDescription("Mention or paste additional users")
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
  botPermissions: [PermissionFlagsBits.KickMembers],
  autocomplete: reasonAutocomplete,
  async execute(interaction, services) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await executeKick(interaction, services);
    } catch (e) {
      await replyError(interaction, "Kick failed", errorMessage(e));
    }
  },
};

async function executeKick(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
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
          `✕ ${target.tag} — ${check.ok ? "not in this server" : check.shortReason}`,
        );
        continue;
      }
      await check.member.kick(reason);
    } catch (e) {
      failures++;
      lines.push(`✕ ${target.tag} — ${errorMessage(e)}`);
      continue;
    }

    const recorded = await recordCase(services, {
      guildId: guild.id,
      action: "kick",
      targetId: target.id,
      moderatorId: interaction.user.id,
      reason,
      ...getCaseLink(interaction),
    });

    lines.push(`✓ ${target.tag}${caseNotRecordedNote(recorded)}`);
  }

  await interaction.editReply(
    cardMessage(actionCard("Kick results", lines, failures, targets.length)),
  );
}
