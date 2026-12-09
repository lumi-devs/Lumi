import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { errorMessage, isSnowflake } from "@lumi/module-kit";
import { cardMessage, ephemeralCard, makeSuccessCard } from "@lumi/ui";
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
  getDeleteDays,
  getReason,
  getTargets,
  recordCase,
  resolveActor,
  validateModerationMember,
} from "../helpers.js";
import { reasonAutocomplete } from "../reasons.js";

export const banAdd: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("ban")
    .setDescription("Ban a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to ban").setRequired(false),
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
        .setDescription("Reason for ban")
        .setMaxLength(512)
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addIntegerOption((o) =>
      o
        .setName("delete_days")
        .setDescription("Days of messages to delete (0-7)")
        .setMinValue(0)
        .setMaxValue(7)
        .setRequired(false),
    ),
  requiredPermit: "mod.ban",
  botPermissions: [PermissionFlagsBits.BanMembers],
  autocomplete: reasonAutocomplete,
  async execute(interaction, services) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await executeBan(interaction, services);
    } catch (e) {
      await replyError(interaction, "Ban failed", errorMessage(e));
    }
  },
};

async function executeBan(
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
      "Specify at least one user to ban.",
    );
    return;
  }

  const reason = getReason(interaction);
  const deleteDays = getDeleteDays(interaction);
  const moderator = interaction.user;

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
        requireMember: false,
        checkImmune: true,
        botCheck: "bannable",
      });
      if (!check.ok) {
        failures++;
        lines.push(`✕ ${target.tag} — ${check.shortReason}`);
        continue;
      }
      await guild.members.ban(target, {
        deleteMessageSeconds: deleteDays * 86400,
        reason,
      });
    } catch (e) {
      failures++;
      lines.push(`✕ ${target.tag} — ${errorMessage(e)}`);
      continue;
    }

    const recorded = await recordCase(services, {
      guildId: guild.id,
      action: "ban",
      targetId: target.id,
      moderatorId: moderator.id,
      reason,
      ...getCaseLink(interaction),
      metadata: { deleteDays },
    });

    lines.push(`✓ ${target.tag}${caseNotRecordedNote(recorded)}`);
  }

  await interaction.editReply(
    cardMessage(actionCard("Ban results", lines, failures, targets.length)),
  );
}

export const banRemove: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("unban")
    .setDescription("Unban a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addStringOption((o) =>
      o.setName("user_id").setDescription("User ID to unban").setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason for unban")
        .setMaxLength(512)
        .setRequired(false)
        .setAutocomplete(true),
    ),
  requiredPermit: "mod.unban",
  botPermissions: [PermissionFlagsBits.BanMembers],
  autocomplete: reasonAutocomplete,
  async execute(interaction, services) {
    const userId = interaction.options.getString("user_id", true);
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    if (!isSnowflake(userId)) {
      await replyError(
        interaction,
        "Invalid ID",
        "User ID must be a valid snowflake",
      );
      return;
    }

    try {
      await guild.bans.remove(userId, reason);
    } catch (e) {
      await replyError(interaction, "Unban failed", errorMessage(e));
      return;
    }

    const recorded = await recordCase(services, {
      guildId: guild.id,
      action: "unban",
      targetId: userId,
      moderatorId: interaction.user.id,
      reason,
      ...getCaseLink(interaction),
    });

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Member unbanned", [
          {
            rows: [
              { label: "User", value: `<@${userId}>` },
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
