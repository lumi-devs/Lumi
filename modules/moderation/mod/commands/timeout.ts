import type { CommandDefinition, TaskDefinition } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { ephemeralCard, makeSuccessCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { formatDuration, parseDurationAmount } from "../../../shared/duration.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import {
  getCaseLink,
  getReason,
  resolveModerationTarget,
} from "../helpers.js";
import { reasonAutocomplete } from "../reasons.js";
import { closeExpiredTimeoutCases, recordTimeoutCase } from "../timeouts.js";

const MaximumTimeoutMs = 28 * 24 * 60 * 60_000;

export const timeoutDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("timeout")
    .setDescription("Timeout a user")
    .addUserOption((o) =>
      o.setName("user").setDescription("User to timeout").setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("duration")
        .setDescription("Duration, e.g. 30s, 10m, 2h, 7d, or a number of minutes")
        .setMaxLength(32)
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
  aliases: ["mute"],
  guildOnly: true,
  botPermissions: [PermissionFlagsBits.ModerateMembers],
  autocomplete: reasonAutocomplete,
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const durationInput = interaction.options.getString("duration", true);
    const durationMs = parseDurationAmount(durationInput, {
      maxMs: MaximumTimeoutMs,
      maxMessage: "Timeouts can last at most 28 days.",
      bareNumberUnit: "m",
    });
    if (durationMs === null) {
      await replyError(
        interaction,
        "Invalid duration",
        "Use a duration like `30s`, `10m`, `2h`, `7d`, or a number of minutes.",
      );
      return;
    }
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
      await resolved.member.timeout(durationMs, reason);
    } catch (e) {
      await replyError(interaction, "Timeout failed", errorMessage(e));
      return;
    }

    const recorded = await recordTimeoutCase(services, {
      guildId: guild.id,
      targetId: target.id,
      moderatorId: interaction.user.id,
      reason,
      durationMs,
      ...getCaseLink(interaction),
      metadata: { durationMs },
    });

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Member timed out", [
          {
            rows: [
              { label: "User", value: target.tag },
              { label: "Duration", value: formatDuration(durationMs) },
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
      const closed = await closeExpiredTimeoutCases(services);
      if (closed > 0) {
        services.observability.logger.info("[mod] timeout cases expired", {
          closed,
        });
      }
    } catch (error) {
      services.observability.logger.warn("[mod] timeout expiry sweep failed", {
        error,
      });
    }
  },
};
