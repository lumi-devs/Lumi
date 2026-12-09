import type { CommandDefinition } from "@lumi/module-kit";
import {
  ephemeralCard,
  makeCard,
  makeEmptyCard,
  makeErrorCard,
  makeSuccessCard,
} from "@lumi/ui";
import { SlashCommandBuilder } from "discord.js";
import { getEconomyConfig } from "../config.js";
import { formatMoney, requireGuild } from "../format.js";
import {
  buyLotteryTickets,
  drawLottery,
  readLastLotteryDraw,
  readLotteryPool,
} from "../lottery.js";

const PurchaseFailure: Record<string, string> = {
  disabled: "The lottery is not running on this server.",
  invalid_amount: "Buy at least one ticket.",
  pool_full: "The ticket pool is full. Wait for the next draw.",
  user_limit: "You have reached your ticket limit for this draw.",
  insufficient_funds: "You do not have enough currency for those tickets.",
};

export const lotteryDef: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("lottery")
    .setDescription("Buy lottery tickets and check the draw")
    .addSubcommand((sub) =>
      sub
        .setName("buy")
        .setDescription("Buy tickets for the current draw")
        .addIntegerOption((option) =>
          option
            .setName("tickets")
            .setDescription("How many tickets to buy")
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(100),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName("status").setDescription("Show the current draw"),
    ),
  async execute(interaction, services) {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const guildId = guild.id;
    const config = await getEconomyConfig(services, guildId);
    const symbol = config.currencySymbol;

    if (interaction.options.getSubcommand() === "buy") {
      const tickets = interaction.options.getInteger("tickets", true);
      const result = await buyLotteryTickets(
        services,
        guildId,
        interaction.user.id,
        tickets,
        config,
      );
      if (!result.ok) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard(
              "Ticket purchase failed",
              PurchaseFailure[result.reason] ?? "The purchase was rejected.",
            ),
          ),
        );
        return;
      }

      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Lottery tickets bought", [
            {
              rows: [
                { label: "Tickets", value: String(result.tickets) },
                { label: "Spent", value: formatMoney(symbol, result.spent) },
                {
                  label: "Your tickets",
                  value: String(result.pool.tickets[interaction.user.id] ?? 0),
                },
                {
                  label: "Draw",
                  value: `<t:${Math.floor(result.pool.drawAt / 1000)}:R>`,
                },
              ],
            },
          ]),
        ),
      );
      return;
    }

    await drawLottery(services, guildId, config);
    const pool = await readLotteryPool(services, guildId);
    const last = await readLastLotteryDraw(services, guildId);
    if (!pool && !last) {
      await interaction.reply(
        ephemeralCard(
          makeEmptyCard(
            "Lottery idle",
            "No draw has started yet.",
            config.lotteryEnabled
              ? "Buy the first ticket with `/lottery buy`."
              : "An administrator can enable the lottery in the economy settings.",
          ),
        ),
      );
      return;
    }

    const rows = pool
      ? [
          { label: "Pot", value: formatMoney(symbol, BigInt(pool.pot)) },
          {
            label: "Tickets sold",
            value: `${pool.totalTickets} / ${config.lotteryMaxTickets}`,
          },
          {
            label: "Ticket price",
            value: formatMoney(symbol, config.lotteryTicketPrice),
          },
          {
            label: "Draw",
            value: `<t:${Math.floor(pool.drawAt / 1000)}:R>`,
          },
          {
            label: "Your tickets",
            value: String(pool.tickets[interaction.user.id] ?? 0),
          },
        ]
      : ["No draw is running right now."];

    const sections = [{ label: "Current draw", rows }];
    if (last) {
      sections.push({
        label: "Last result",
        rows: [
          { label: "Winner", value: `<@${last.winnerId}>` },
          {
            label: "Payout",
            value: formatMoney(symbol, BigInt(last.payout)),
          },
          { label: "Burned", value: formatMoney(symbol, BigInt(last.burned)) },
          {
            label: "Drawn",
            value: `<t:${Math.floor(last.drawnAt / 1000)}:R>`,
          },
        ],
      });
    }

    await interaction.reply(
      ephemeralCard(
        makeCard("info", "Lottery", sections, {
          subtitle: `${config.lotteryHouseEdge * 100}% house edge`,
          footer: config.lotteryEnabled
            ? "One winner takes the pot at the scheduled draw."
            : "The lottery is disabled.",
        }),
      ),
    );
  },
};
