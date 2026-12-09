import type {
  CommandDefinition,
  ComponentHandlerDefinition,
} from "@lumi/module-kit";
import {
  type CardReply,
  ephemeralCard,
  makeEmptyCard,
} from "@lumi/ui";
import { type Guild, SlashCommandBuilder } from "discord.js";
import {
  buildLeaderboardCard,
  parseLeaderboardButton,
  resolveLeaderboardNames,
} from "../../../shared/leaderboard.js";
import { getEconomyConfig } from "../config.js";
import { formatMoney, requireGuild } from "../format.js";
import { loadLeaderboardPage } from "../leaderboard.js";

export const BaltopPrefix = "economy:baltop";

export async function renderBaltop(
  services: Parameters<CommandDefinition["execute"]>[1],
  guild: Guild,
  requestedPage: number,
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
    customIdPrefix: BaltopPrefix,
  });
}

export const leaderboardDef: CommandDefinition = {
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
    const card = await renderBaltop(services, guild, requestedPage);
    await interaction.reply(ephemeralCard(card));
  },
};

export const baltopComponent: ComponentHandlerDefinition = {
  customIdPrefix: BaltopPrefix,
  async handler(interaction, services) {
    if (!interaction.isButton()) return;
    const parsed = parseLeaderboardButton(interaction.customId, BaltopPrefix);
    if (!parsed || !interaction.guild) return;

    await interaction.deferUpdate();
    const card = await renderBaltop(
      services,
      interaction.guild,
      parsed.page + 1,
    );
    await interaction.editReply(card);
  },
};
