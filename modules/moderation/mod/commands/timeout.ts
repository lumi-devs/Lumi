import type { CommandDefinition, TaskDefinition } from "@lumi/module-kit";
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

export const timeoutDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("timeout")
    .setDescription("Timeout a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to timeout").setRequired(true),
    )
    .addIntegerOption((o) =>
      o
        .setName("duration")
        .setDescription("Duration in minutes")
        .setMinValue(1)
        .setMaxValue(40320)
        .setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason for timeout")
        .setMaxLength(512)
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((o) =>
      o
        .setName("message_id")
        .setDescription("Message ID to link to this case")
        .setRequired(false),
    ),
  requiredPermit: "mod.timeout",
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const duration = interaction.options.getInteger("duration", true);
    const reason = getReason(interaction);
    const guild = interaction.guild!;
    try {
      const config = await getModerationConfig(services, guild.id);
      const resolved = await resolveModerationTarget(interaction, {
        target,
        config,
        action: "timeout",
        requireMember: true,
        checkImmune: true,
        botCheck: "moderatable",
      });
      if (!resolved.ok || !resolved.member) return;
      await resolved.member.timeout(duration * 60 * 1000, reason);
    } catch (e) {
      await replyError(interaction, "Timeout failed", errorMessage(e));
      return;
    }

    const recorded = await recordCase(services, {
      guildId: guild.id,
      kind: "timeout",
      targetId: target.id,
      moderatorId: interaction.user.id,
      reason,
      ...getCaseLink(interaction),
      duration: duration * 60,
      expiresAt: new Date(Date.now() + duration * 60 * 1000),
      metadata: { duration },
    });

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Member timed out", [
          {
            rows: [
              { label: "User", value: target.tag },
              {
                label: "Duration",
                value: `${duration} minute${duration === 1 ? "" : "s"}`,
              },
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

export const timeoutExpiryTask: TaskDefinition = {
  name: "timeout-expiry",
  cron: "*/5 * * * *",
  async handler(services) {
    try {
      const closed =
        await services.db.moderation.closeExpiredTimeouts(new Date());
      if (closed.count > 0) {
        services.observability.logger.info("[mod] timeout cases expired", {
          closed: closed.count,
        });
      }
    } catch (error) {
      services.observability.logger.warn("[mod] timeout expiry sweep failed", {
        error,
      });
    }
  },
};
