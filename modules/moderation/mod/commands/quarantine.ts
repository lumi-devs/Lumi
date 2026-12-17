import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { makeSuccessCard, makeWarningCard } from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { quarantineCacheKey } from "../../../shared/security.js";
import { getModerationConfig } from "../config.js";
import {
  applyQuarantine,
  getCaseLink,
  getReason,
  recordCase,
  resolveModerationTarget,
  restoreRolesAfterQuarantine,
} from "../helpers.js";
import { reasonAutocomplete } from "../reasons.js";

async function addQuarantine(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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

    await interaction.editReply(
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
    );
  } catch (e) {
    await replyError(interaction, "Quarantine failed", errorMessage(e));
  }
}

async function removeQuarantine(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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

    const actorTop =
      actor.id === guild.ownerId ? Infinity : actor.roles.highest.position;

    let validRoles: string[];
    try {
      validRoles = await restoreRolesAfterQuarantine({
        guild,
        member,
        oldRoleIds: oldRoles,
        actorPosition: actorTop,
        reason,
      });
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
      await services.modlog
        ?.closeCase({
          guildId: guild.id,
          caseId: quarantineCase.id,
          reason: "Quarantine lifted",
        })
        .catch(() => undefined);
    }

    await services.db.cache
      .del(quarantineCacheKey(guild.id, target.id))
      .catch(() => undefined);

    const recorded = await recordCase(services, {
      guildId: guild.id,
      action: "unquarantine",
      targetId: target.id,
      moderatorId: interaction.user.id,
      reason,
      ...getCaseLink(interaction),
    });

    await interaction.editReply(
      makeSuccessCard(
        "Quarantine lifted",
        [
          {
            rows: [
              { label: "Roles restored", value: String(validRoles.length) },
              { label: "Reason", value: reason },
              ...(recorded.ok
                ? []
                : [{ label: "Case", value: "Not recorded" }]),
            ],
          },
        ],
        {
          subtitle: target.tag,
          thumbnailUrl: target.displayAvatarURL({ size: 128 }),
          footer: recorded.ok
            ? undefined
            : "Check the bot logs for the case write error",
        },
      ),
    );
  } catch (e) {
    await replyError(interaction, "Unquarantine failed", errorMessage(e));
  }
}

export const quarantineDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("quarantine")
    .setDescription("Manage member quarantine")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription(
          "Quarantine a user (assign quarantine role, remove other roles)",
        )
        .addUserOption((o) =>
          o
            .setName("user")
            .setDescription("User to quarantine")
            .setRequired(true),
        )
        .addStringOption((o) =>
          o
            .setName("reason")
            .setDescription("Reason")
            .setMaxLength(512)
            .setRequired(false)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove quarantine from a user")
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
            .setRequired(false)
            .setAutocomplete(true),
        ),
    ),
  requiredPermit: "mod.quarantine",
  guildOnly: true,
  botPermissions: [PermissionFlagsBits.ManageRoles],
  autocomplete: reasonAutocomplete,
  async execute(interaction, services) {
    const sub = interaction.options.getSubcommand();
    if (sub === "add") {
      await addQuarantine(interaction, services);
      return;
    }
    if (sub === "remove") {
      await removeQuarantine(interaction, services);
      return;
    }
    await replyError(
      interaction,
      "Usage",
      "Use `/quarantine add` or `/quarantine remove`.",
    );
  },
};
