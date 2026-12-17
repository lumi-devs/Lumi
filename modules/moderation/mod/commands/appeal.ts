import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import {
  createStringSelectMenu,
  ephemeralCard,
  makeEmptyCard,
  makeInfoCard,
  row,
} from "@lumi/ui";
import { type ChatInputCommandInteraction, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import {
  appealCooldownRemaining,
  listAppealableCases,
  resolveAppealCase,
  showAppealModal,
} from "../appeals.js";
import { caseTypeLabel } from "../cases.js";
import { getModerationConfig } from "../config.js";
import { ModIds } from "../ids.js";

const MaxListedAppeals = 25;

async function listAppealOptions(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) {
    await replyError(interaction, "Server only", "Appeals run in servers.");
    return;
  }
  const config = await getModerationConfig(services, guild.id);
  if (!config.appealsEnabled) {
    await replyError(
      interaction,
      "Appeals disabled",
      "Appeals are disabled on this server.",
    );
    return;
  }

  const remaining = await appealCooldownRemaining(
    services,
    guild.id,
    interaction.user.id,
    config.appealCooldownHours,
  );
  if (remaining > 0) {
    const until = Math.floor((Date.now() + remaining) / 1000);
    await replyError(
      interaction,
      "Cooldown",
      `You can open another appeal <t:${until}:R>.`,
    );
    return;
  }

  const cases = await listAppealableCases(
    services,
    guild.id,
    interaction.user.id,
  );
  if (cases.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeEmptyCard(
          "No active punishments",
          "You have no active case that can be appealed.",
        ),
      ),
    );
    return;
  }

  const options = cases.slice(0, MaxListedAppeals).map((modCase) => {
    const reason = (modCase.reason ?? "No reason recorded").slice(0, 80);
    return {
      label: `#${modCase.caseNumber} ${caseTypeLabel(modCase.type)}`.slice(
        0,
        100,
      ),
      value: String(modCase.caseNumber),
      description: reason,
    };
  });

  await interaction.reply(
    ephemeralCard(
      makeInfoCard(
        "Open an appeal",
        [
          "Choose the punishment you want reviewed.",
          "Your appeal opens a private thread with the moderation team.",
        ],
        {
          actionRows: [
            row(
              createStringSelectMenu({
                customId: ModIds.appealOpen,
                placeholder: "Choose a case to appeal",
                options,
              }),
            ),
          ],
          separatorAboveActionRows: true,
        },
      ),
    ),
  );
}

export const appealDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("appeal")
    .setDescription("Appeal an active moderation case against you")
    .addIntegerOption((o) =>
      o
        .setName("case")
        .setDescription("Case number to appeal")
        .setMinValue(1)
        .setRequired(false),
    ),
  guildOnly: true,
  async execute(interaction, services) {
    const guild = interaction.guild;
    if (!guild) {
      await replyError(interaction, "Server only", "Appeals run in servers.");
      return;
    }

    const caseNumber = interaction.options.getInteger("case");
    if (caseNumber === null) {
      try {
        await listAppealOptions(interaction, services);
      } catch (error) {
        await replyError(interaction, "Appeal failed", errorMessage(error));
      }
      return;
    }

    try {
      const config = await getModerationConfig(services, guild.id);
      if (!config.appealsEnabled) {
        await replyError(
          interaction,
          "Appeals disabled",
          "Appeals are disabled on this server.",
        );
        return;
      }
      const remaining = await appealCooldownRemaining(
        services,
        guild.id,
        interaction.user.id,
        config.appealCooldownHours,
      );
      if (remaining > 0) {
        const until = Math.floor((Date.now() + remaining) / 1000);
        await replyError(
          interaction,
          "Cooldown",
          `You can open another appeal <t:${until}:R>.`,
        );
        return;
      }

      const eligibility = await resolveAppealCase(
        services,
        guild.id,
        interaction.user.id,
        caseNumber,
      );
      if (!eligibility.ok) {
        await replyError(interaction, eligibility.title, eligibility.message);
        return;
      }
      await showAppealModal(interaction, caseNumber);
    } catch (error) {
      await replyError(interaction, "Appeal failed", errorMessage(error));
    }
  },
};
