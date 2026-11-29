import { errorMessage } from "@lumi/foundation";
import type { CommandDefinition } from "@lumi/module-kit";
import { ephemeralCard, makeSuccessCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { tryWithLock } from "../../../shared/lock.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import {
  applyQuarantine,
  getCaseLink,
  getReason,
  resolveModerationTarget,
} from "../helpers.js";

export const warnDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("warn")
    .setDescription("Warn a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to warn").setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason for warning")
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
  requiredPermit: "mod.warn",
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    try {
      const config = await getModerationConfig(services, guild.id);
      const resolved = await resolveModerationTarget(interaction, {
        target,
        config,
        action: "warn",
        requireMember: false,
        checkImmune: true,
      });
      if (!resolved.ok) return;
      const { member } = resolved;

      const lockKey = `lumi:mod:warn:${guild.id}:${target.id}`;
      const locked = await tryWithLock(
        services,
        lockKey,
        15_000,
        async () => {
          await services.helpers.moderation.create({
            guildId: guild.id,
            kind: "warn",
            targetId: target.id,
            moderatorId: interaction.user.id,
            reason,
            ...getCaseLink(interaction),
          });

          const warnCount = await services.helpers.moderation.countActive(
            guild.id,
            "warn",
            target.id,
          );
          const threshold = config.warnThresholds[String(warnCount)];
          let autoAction: string | null = null;

          if (member && threshold) {
            try {
              if (threshold.action === "quarantine") {
                const roleId = config.quarantineRoleId;
                if (!roleId) {
                  autoAction =
                    "quarantine skipped - set the Quarantine Role in /lumi → Moderation";
                } else {
                  const role =
                    guild.roles.cache.get(roleId) ??
                    (await guild.roles.fetch(roleId).catch(() => null));
                  if (!role) {
                    autoAction =
                      "quarantine skipped - the configured Quarantine Role no longer exists";
                  } else if (!member.manageable) {
                    autoAction = "quarantine failed - my role is too low";
                  } else {
                    const qResult = await applyQuarantine({
                      services,
                      guild,
                      member,
                      quarantineRole: role,
                      reason: `Automatic action after ${warnCount} warnings`,
                      moderatorId: interaction.client.user!.id,
                      caseLink: getCaseLink(interaction),
                      metadata: { automatic: true, warnCount },
                    });
                    autoAction = qResult.ok
                      ? "quarantine"
                      : "quarantine skipped - user is already quarantined";
                  }
                }
              } else if (threshold.action === "timeout") {
                if (!member.moderatable) {
                  autoAction = "timeout failed - my role is too low";
                } else {
                  await member.timeout(
                    (threshold.duration ?? 60) * 1000,
                    `Warn threshold (${warnCount} warnings)`,
                  );
                  await services.helpers.moderation.create({
                    guildId: guild.id,
                    kind: "timeout",
                    targetId: target.id,
                    moderatorId: interaction.client.user!.id,
                    reason: `Automatic action after ${warnCount} warnings`,
                    ...getCaseLink(interaction),
                    metadata: { automatic: true, warnCount },
                  });
                  autoAction = "timeout";
                }
              } else if (threshold.action === "kick") {
                if (!member.kickable) {
                  autoAction = "kick failed - my role is too low";
                } else {
                  await member.kick(`Warn threshold (${warnCount} warnings)`);
                  await services.helpers.moderation.create({
                    guildId: guild.id,
                    kind: "kick",
                    targetId: target.id,
                    moderatorId: interaction.client.user!.id,
                    reason: `Automatic action after ${warnCount} warnings`,
                    ...getCaseLink(interaction),
                    metadata: { automatic: true, warnCount },
                  });
                  autoAction = "kick";
                }
              } else {
                if (!member.bannable) {
                  autoAction = "ban failed - my role is too low";
                } else {
                  await guild.members.ban(member, {
                    reason: `Warn threshold (${warnCount} warnings)`,
                  });
                  await services.helpers.moderation.create({
                    guildId: guild.id,
                    kind: "ban",
                    targetId: target.id,
                    moderatorId: interaction.client.user!.id,
                    reason: `Automatic action after ${warnCount} warnings`,
                    ...getCaseLink(interaction),
                    metadata: { automatic: true, warnCount },
                  });
                  autoAction = "ban";
                }
              }
            } catch (error) {
              autoAction = `failed: ${errorMessage(error)}`;
            }
          }

          return { warnCount, autoAction };
        },
        5_000,
      );

      if (!locked.ok) {
        await replyError(
          interaction,
          "Busy",
          "Another warning is currently being processed for this user. Please try again.",
        );
        return;
      }

      const { warnCount, autoAction } = locked.value;
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Warned", [
            `**User**\n${target.tag} (\`${target.id}\`)`,
            `**Warnings**\n${warnCount}`,
            `**Reason**\n${reason}`,
            ...(autoAction ? [`**Automatic action**\n${autoAction}`] : []),
          ]),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Warn failed", errorMessage(e));
    }
  },
};
