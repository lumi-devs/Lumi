import type { CommandDefinition } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { ephemeralCard, makeSuccessCard, makeWarningCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { botMember } from "../../../shared/roles.js";
import { getModerationConfig } from "../config.js";
import {
  applyQuarantine,
  getCaseLink,
  getReason,
  quarantineCacheKey,
  resolveModerationTarget,
} from "../helpers.js";

export const quarantineDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("quarantine")
    .setDescription(
      "Quarantine a user (assign quarantine role, remove other roles)",
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) =>
      o.setName("user").setDescription("User to quarantine").setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason")
        .setMaxLength(512)
        .setRequired(false)
        .setAutocomplete(true),
    ),
  requiredPermit: "mod.quarantine",
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    try {
      const config = await getModerationConfig(services, guild.id);
      if (!config.quarantineRoleId) {
        await replyError(
          interaction,
          "Not configured",
          "No quarantine role is set. Choose one in the moderation module settings first.",
        );
        return;
      }

      const resolved = await resolveModerationTarget(interaction, {
        target,
        config,
        action: "quarantine",
        requireMember: true,
        checkImmune: true,
        botCheck: "manageable",
      });
      if (!resolved.ok || !resolved.member) return;

      const quarantineRole =
        guild.roles.cache.get(config.quarantineRoleId) ??
        (await guild.roles.fetch(config.quarantineRoleId).catch(() => null));
      if (!quarantineRole) {
        await replyError(
          interaction,
          "Quarantine failed",
          "The quarantine role no longer exists. Set a new one in the moderation module settings.",
        );
        return;
      }

      const result = await applyQuarantine({
        services,
        guild,
        member: resolved.member,
        quarantineRole,
        reason,
        moderatorId: interaction.user.id,
        caseLink: getCaseLink(interaction),
      });

      if (!result.ok) {
        await replyError(
          interaction,
          "Already quarantined",
          "This user is already quarantined.",
        );
        return;
      }

      await interaction.reply(
        ephemeralCard(
          makeWarningCard(
            "Member quarantined",
            [
              {
                rows: [
                  { label: "Role", value: quarantineRole.toString() },
                  { label: "Reason", value: reason },
                  ...(result.caseRecorded
                    ? []
                    : [{ label: "Case", value: "Not recorded" }]),
                ],
              },
            ],
            {
              subtitle: target.tag,
              thumbnailUrl: target.displayAvatarURL({ size: 128 }),
              footer: result.caseRecorded
                ? undefined
                : "Check the bot logs for the case write error",
            },
          ),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Quarantine failed", errorMessage(e));
    }
  },
};

export const unquarantineDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("unquarantine")
    .setDescription("Remove quarantine from a user")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((o) =>
      o
        .setName("user")
        .setDescription("User to unquarantine")
        .setRequired(true),
    )
    .addStringOption((o) =>
      o
        .setName("reason")
        .setDescription("Reason")
        .setMaxLength(512)
        .setRequired(false),
    ),
  requiredPermit: "mod.quarantine",
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const reason = getReason(interaction);
    const guild = interaction.guild!;

    try {
      const resolved = await resolveModerationTarget(interaction, {
        target,
        action: "unquarantine",
        requireMember: true,
        checkImmune: false,
        botCheck: "manageable",
      });
      if (!resolved.ok || !resolved.member) return;

      const { actor, member } = resolved;
      const quarantineCase = await services.db.moderation.findActive(
        guild.id,
        "quarantine",
        target.id,
      );

      const meta =
        quarantineCase?.metadata &&
        typeof quarantineCase.metadata === "object" &&
        !Array.isArray(quarantineCase.metadata)
          ? (quarantineCase.metadata as { oldRoles?: unknown })
          : null;
      const oldRoles = Array.isArray(meta?.oldRoles)
        ? meta.oldRoles.filter((id): id is string => typeof id === "string")
        : [];

      const botTop = (await botMember(guild))?.roles.highest.position ?? 0;
      const actorTop =
        actor.id === guild.ownerId ? Infinity : actor.roles.highest.position;
      const validRoles = oldRoles
        .map((id) => guild.roles.cache.get(id))
        .filter((r): r is NonNullable<typeof r> =>
          Boolean(
            r && !r.managed && r.position < botTop && r.position < actorTop,
          ),
        )
        .map((r) => r.id);

      const preservedRoles = member.roles.cache
        .filter(
          (r) =>
            r.id !== guild.id &&
            (r.managed ||
              Boolean(r.tags?.premiumSubscriberRole) ||
              r.position >= botTop),
        )
        .map((r) => r.id);

      try {
        await member.roles.set(
          [...new Set([...validRoles, ...preservedRoles])],
          reason,
        );
      } catch (error) {
        services.observability?.logger?.warn?.(
          "unquarantine role restore failed",
          { error },
        );
        await replyError(
          interaction,
          "Failed",
          "I could not restore that member's roles. Check my role hierarchy and permissions.",
        );
        return;
      }

      if (quarantineCase) {
        await services.db.moderation.close(quarantineCase.id);
      }

      await services.db.cache
        .del(quarantineCacheKey(guild.id, target.id))
        .catch(() => undefined);

      await services.db.moderation.create({
        guildId: guild.id,
        kind: "unquarantine",
        targetId: target.id,
        moderatorId: interaction.user.id,
        reason,
        ...getCaseLink(interaction),
      });

      await interaction.reply(
        ephemeralCard(
          makeSuccessCard(
            "Quarantine lifted",
            [
              {
                rows: [
                  { label: "Roles restored", value: String(validRoles.length) },
                  { label: "Reason", value: reason },
                ],
              },
            ],
            {
              subtitle: target.tag,
              thumbnailUrl: target.displayAvatarURL({ size: 128 }),
            },
          ),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Unquarantine failed", errorMessage(e));
    }
  },
};
