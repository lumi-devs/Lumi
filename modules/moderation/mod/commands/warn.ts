import {
  type CommandDefinition,
  errorMessage,
  type ModuleServices,
  withKeyLock,
} from "@lumi/module-kit";
import {
  ephemeralCard,
  makeSuccessCard,
} from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { getModerationConfig } from "../config.js";
import { applyWarnEscalation, escalationFailure } from "../escalation.js";
import {
  getCaseLink,
  getReason,
  recordCase,
  resolveModerationTarget,
} from "../helpers.js";
import { reasonAutocomplete } from "../reasons.js";

type ModerationCaseRow = Awaited<
  ReturnType<ModuleServices["db"]["moderation"]["findByNumber"]>
>;

async function closeWarning(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
  guildId: string,
  modCase: NonNullable<ModerationCaseRow>,
): Promise<void> {
  if (!modCase.active) {
    await replyError(
      interaction,
      "Already closed",
      `Case #${modCase.caseNumber} is already closed.`,
    );
    return;
  }

  const closed = await services.modlog?.closeCase({
    guildId,
    caseId: modCase.id,
    reason: `Warning #${modCase.caseNumber} removed`,
  });
  if (!closed) {
    await replyError(
      interaction,
      "Close failed",
      `Case #${modCase.caseNumber} could not be closed. Try again.`,
    );
    return;
  }
  const remaining = await services.db.moderation.countActive(
    guildId,
    "warn",
    modCase.targetId,
  );

  await interaction.reply(
    ephemeralCard(
      makeSuccessCard("Warning removed", [
        {
          rows: [
            { label: "Case", value: `#${modCase.caseNumber}` },
            { label: "User", value: `<@${modCase.targetId}>` },
            { label: "Remaining warnings", value: String(remaining) },
            ...(modCase.reason
              ? [{ label: "Reason", value: modCase.reason }]
              : []),
          ],
        },
      ]),
    ),
  );
}

async function removeWarning(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
  guildId: string,
): Promise<void> {
  const caseId = interaction.options.getInteger("id");
  const user = interaction.options.getUser("user");
  if ((caseId === null) === (user === null)) {
    await replyError(
      interaction,
      "Choose one",
      "Provide either a case ID or a user.",
    );
    return;
  }

  if (caseId !== null) {
    const found = await services.db.moderation.findByNumber(
      guildId,
      caseId,
    );
    if (found?.type !== "WARN") {
      await replyError(
        interaction,
        "Not a warning",
        `Case #${caseId} is not a warning.`,
      );
      return;
    }
    await closeWarning(interaction, services, guildId, found);
    return;
  }

  if (!user) return;
  const active = await services.db.moderation.findActive(
    guildId,
    "warn",
    user.id,
  );
  if (!active) {
    await replyError(
      interaction,
      "No active warning",
      `${user.tag} has no active warning.`,
    );
    return;
  }
  await closeWarning(interaction, services, guildId, active);
}

export const warnDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("warn")
    .setDescription("Warn a user or remove an active warning")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Warn a user")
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
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Close an active warning")
        .addIntegerOption((o) =>
          o
            .setName("id")
            .setDescription("Case ID to close")
            .setMinValue(1)
            .setRequired(false),
        )
        .addUserOption((o) =>
          o
            .setName("user")
            .setDescription("Close the newest active warning for this user")
            .setRequired(false),
        ),
    ),
  requiredPermit: "mod.warn",
  autocomplete: reasonAutocomplete,
  async execute(interaction, services) {
    const guild = interaction.guild!;
    const sub = interaction.options.getSubcommand();

    if (sub !== "add" && sub !== "remove") {
      await replyError(
        interaction,
        "Usage",
        "Use `/warn add` or `/warn remove`.",
      );
      return;
    }

    if (sub === "remove") {
      try {
        await removeWarning(interaction, services, guild.id);
      } catch (e) {
        await replyError(interaction, "Remove failed", errorMessage(e));
      }
      return;
    }

    const target = interaction.options.getUser("user", true);
    const reason = getReason(interaction);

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
      let acquired = false;
      const locked = await withKeyLock(
        services,
        lockKey,
        async () => {
          acquired = true;
          const recorded = await recordCase(services, {
            guildId: guild.id,
            action: "warn",
            targetId: target.id,
            moderatorId: interaction.user.id,
            reason,
            ...getCaseLink(interaction),
          });
          if (!recorded.ok) {
            throw new Error(`Could not record the warning: ${recorded.error}`);
          }

          const warnCount = await services.db.moderation.countActive(
            guild.id,
            "warn",
            target.id,
          );
          const threshold = config.warnThresholds[String(warnCount)];
          let autoAction: string | null = null;

          if (member && threshold) {
            try {
              autoAction = await applyWarnEscalation({
                services,
                guild,
                member,
                threshold,
                warnCount,
                config,
                botId: interaction.client.user!.id,
                caseLink: getCaseLink(interaction),
              });
            } catch (error) {
              autoAction = escalationFailure(error);
            }
          }

          return { warnCount, autoAction };
        },
        { lockTtlMs: 15_000, deadlineMs: 5_000 },
      ).catch((error) => {
        if (acquired) throw error;
        return null;
      });

      if (!locked) {
        await replyError(
          interaction,
          "Busy",
          "Another warning is currently being processed for this user. Please try again.",
        );
        return;
      }

      const { warnCount, autoAction } = locked;
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard(
            "Warning added",
            [
              {
                rows: [
                  { label: "User", value: target.tag },
                  { label: "Warnings", value: `${warnCount} active` },
                  { label: "Reason", value: reason },
                  ...(autoAction
                    ? [{ label: "Automatic action", value: autoAction }]
                    : []),
                ],
              },
            ],
            { thumbnailUrl: target.displayAvatarURL({ size: 128 }) },
          ),
        ),
      );
    } catch (e) {
      await replyError(interaction, "Warn failed", errorMessage(e));
    }
  },
};
