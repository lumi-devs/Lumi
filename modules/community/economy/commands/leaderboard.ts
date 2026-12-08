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
  leaderboardPage,
  parseLeaderboardButton,
  resolveLeaderboardNames,
} from "../../../shared/leaderboard.js";
import { getEconomyConfig } from "../config.js";
import { formatMoney, requireGuild } from "../format.js";

const PerPage = 10;
export const BaltopPrefix = "economy:baltop";

export async function renderBaltop(
  services: Parameters<CommandDefinition["execute"]>[1],
  guild: Guild,
  requestedPage: number,
): Promise<CardReply> {
  const guildId = guild.id;
  const config = await getEconomyConfig(services, guildId);
  const symbol = config.currencySymbol;

  const total = await services.db.economy.count(guildId);
  const { page, totalPages, offset } = leaderboardPage(
    requestedPage,
    total,
    PerPage,
  );

  const users = await services.db.economy.leaderboard(
    guildId,
    PerPage,
    offset,
  );
  if (users.length === 0) {
    return makeEmptyCard(
      "Leaderboard is empty",
      "Nobody has earned currency in this server yet.",
      "Run `/daily` or `/work` to start the board.",
    );
  }

  const names = await resolveLeaderboardNames(
    guild,
    users.map((user: { userId: string }) => user.userId),
  );
  const lines = users.map(
    (user: { userId: string; balance: bigint }, index: number) =>
      `**#${offset + index + 1}** ${
        names.get(user.userId) ?? "Former member"
      } — ${formatMoney(symbol, user.balance)}`,
  );

  return buildLeaderboardCard({
    title: "Richest users",
    subtitle: guild.name,
    accent: "info",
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
