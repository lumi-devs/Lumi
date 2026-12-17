import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  isSnowflake,
} from "@lumi/module-kit";
import {
  type CardReply,
  ephemeralCard,
  makeEmptyCard,
  makeErrorCard,
} from "@lumi/ui";
import { type Guild, SlashCommandBuilder } from "discord.js";
import {
  buildLeaderboardCard,
  parseLeaderboardButton,
  resolveLeaderboardNames,
} from "../../../shared/leaderboard.js";
import { getEconomyConfig } from "../config.js";
import { BaltopPrefix } from "../constants.js";
import { formatMoney, requireGuild } from "../format.js";
import { loadLeaderboardPage } from "../leaderboard.js";

export async function renderBaltop(
  services: Parameters<CommandDefinition["execute"]>[1],
  guild: Guild,
  requestedPage: number,
  ownerId?: string,
): Promise<CardReply> {
  const config = await getEconomyConfig(services, guild.id);
  const symbol = config.currencySymbol;

  const { page, totalPages, total, offset, rows } = await loadLeaderboardPage(
    services,
    guild,
    requestedPage,
  );
  if (rows.length === 0) {
    return makeEmptyCard(
      "Leaderboard is empty",
      "Nobody has earned currency in this server yet.",
      "Run `/daily` or `/work` to start the board.",
    );
  }

  const names = await resolveLeaderboardNames(
    guild,
    rows.map((row) => row.userId),
  );
  const lines = rows.map(
    (row, index) =>
      `**#${offset + index + 1}** ${
        names.get(row.userId) ?? "Former member"
      } — ${formatMoney(symbol, row.balance)}`,
  );

  return buildLeaderboardCard({
    title: "Richest users",
    subtitle: guild.name,
    accent: "gold",
    lines,
    page,
    totalPages,
    total,
    customIdPrefix: ownerId ? `${BaltopPrefix}:${ownerId}` : BaltopPrefix,
  });
}

export const leaderboardDef: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("baltop")
    .setDescription("View the richest users")
    .addIntegerOption((option) =>
      option
        .setName("page")
        .setDescription("Page number")
        .setMinValue(1)
        .setRequired(false),
    ),
  async execute(interaction, services) {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const requestedPage = interaction.options.getInteger("page") ?? 1;
    const card = await renderBaltop(
      services,
      guild,
      requestedPage,
      interaction.user.id,
    );
    await interaction.reply(ephemeralCard(card));
  },
};

export const baltopComponent: ComponentHandlerDefinition = {
  customIdPrefix: BaltopPrefix,
  async handler(interaction, services) {
    if (!interaction.isButton() || !interaction.guild) return;

    const rest = interaction.customId.slice(BaltopPrefix.length + 1);
    const firstSep = rest.indexOf(":");
    const ownerCandidate = firstSep > 0 ? rest.slice(0, firstSep) : null;
    const prefix =
      ownerCandidate && isSnowflake(ownerCandidate)
        ? `${BaltopPrefix}:${ownerCandidate}`
        : BaltopPrefix;
    if (
      ownerCandidate &&
      isSnowflake(ownerCandidate) &&
      interaction.user.id !== ownerCandidate
    ) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Not your panel",
            "This leaderboard belongs to another member. Run `/baltop` to open your own.",
          ),
        ),
      );
      return;
    }

    const parsed = parseLeaderboardButton(interaction.customId, prefix);
    if (!parsed) return;

    try {
      await interaction.deferUpdate();
      const card = await renderBaltop(
        services,
        interaction.guild,
        parsed.page + 1,
        ownerCandidate && isSnowflake(ownerCandidate)
          ? ownerCandidate
          : interaction.user.id,
      );
      await interaction.editReply(card);
    } catch (error) {
      services.observability?.logger?.warn?.(
        "[economy] baltop pagination failed",
        { guildId: interaction.guild.id, error },
      );
      if (interaction.deferred || interaction.replied) {
        await interaction
          .editReply(
            makeErrorCard(
              "Leaderboard unavailable",
              "Could not load that leaderboard page.",
            ),
          )
          .catch(() => undefined);
      }
    }
  },
};
