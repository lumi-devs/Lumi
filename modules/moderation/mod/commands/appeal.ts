import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import {
  type CardReply,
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
import {
  caseTypeLabel,
  loadTargetCases,
  moderatorTags,
  selectActiveWarnings,
} from "../cases.js";
import { getModerationConfig } from "../config.js";
import { ModIds } from "../ids.js";

const MaxListedAppeals = 25;
const MyWarningsLimit = 10;

export async function buildMyWarningsCard(
  services: ModuleServices,
  guildId: string,
  userId: string,
  userTag: string,
): Promise<CardReply> {
  const rows = await loadTargetCases(services, guildId, userId);
  const allWarnings = selectActiveWarnings(rows, userId);
  const warnings = allWarnings.slice(0, MyWarningsLimit);
  if (warnings.length === 0) {
    return makeEmptyCard(
      "Your active warnings",
      "You have no active warnings.",
    );
  }

  const tags = await moderatorTags(services.client, warnings);
  const lines = warnings.map((warning) => {
    const timestamp = Math.floor(new Date(warning.createdAt).getTime() / 1000);
    const when = Number.isFinite(timestamp) ? `<t:${timestamp}:d>` : "unknown";
    const reason = (warning.reason ?? "No reason recorded").slice(0, 120);
    const moderator = tags.get(warning.moderatorId) ?? warning.moderatorId;
    return `\`#${warning.caseNumber}\` ${caseTypeLabel(warning.type)} — ${reason} · ${moderator} · ${when}`;
  });

  return makeInfoCard("Your active warnings", lines, {
    subtitle: userTag,
    footer: `${allWarnings.length} active warning${allWarnings.length === 1 ? "" : "s"}${allWarnings.length > warnings.length ? ` · showing latest ${warnings.length}` : ""} · only visible to you`,
  });
}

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

async function openAppeal(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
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
}

async function viewMyWarnings(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) {
    await replyError(interaction, "Server only", "Warnings are server-scoped.");
    return;
  }
  try {
    const card = await buildMyWarningsCard(
      services,
      guildId,
      interaction.user.id,
      interaction.user.tag,
    );
    await interaction.reply(ephemeralCard(card));
  } catch (e) {
    await replyError(interaction, "Warnings lookup failed", errorMessage(e));
  }
}

export const appealDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("appeal")
    .setDescription("Appeal moderation cases or view your active warnings")
    .addSubcommand((sub) =>
      sub
        .setName("open")
        .setDescription("Appeal an active moderation case against you")
        .addIntegerOption((o) =>
          o
            .setName("case")
            .setDescription("Case number to appeal")
            .setMinValue(1)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("warnings")
        .setDescription("Show your active warnings"),
    ),
  guildOnly: true,
  async execute(interaction, services) {
    const sub = interaction.options.getSubcommand();
    if (sub === "open") {
      await openAppeal(interaction, services);
      return;
    }
    if (sub === "warnings") {
      await viewMyWarnings(interaction, services);
      return;
    }
    await replyError(
      interaction,
      "Usage",
      "Use `/appeal open` or `/appeal warnings`.",
    );
  },
};
