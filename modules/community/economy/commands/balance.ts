import type { CommandDefinition } from "@lumi/module-kit";
import { ephemeralCard, makeCard } from "@lumi/ui";
import { SlashCommandBuilder } from "discord.js";
import { getEconomyConfig } from "../config.js";
import { formatMoney, requireGuild } from "../format.js";
import { getOrCreateUser } from "../store.js";

export const balanceDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("balance")
    .setDescription("Check your or another user's balance")
    .addUserOption((option) =>
      option.setName("user").setDescription("User to check").setRequired(false),
    ),
  async execute(interaction, services) {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const target = interaction.options.getUser("user") ?? interaction.user;
    const config = await getEconomyConfig(services, guild.id);
    const user = await getOrCreateUser(services, guild.id, target.id, config);

    const symbol = config.currencySymbol;
    const body = [
      {
        label: "Balance",
        rows: [
          { label: "Wallet", value: formatMoney(symbol, user.balance) },
          { label: "Bank", value: formatMoney(symbol, user.bankBalance) },
          {
            label: "Total",
            value: formatMoney(symbol, user.balance + user.bankBalance),
          },
        ],
      },
      {
        label: "Lifetime",
        rows: [
          { label: "Earned", value: formatMoney(symbol, user.totalEarned) },
          { label: "Spent", value: formatMoney(symbol, user.totalSpent) },
        ],
      },
    ];
    const options = {
      subtitle: `${target.username} · ${config.currencyName}`,
      thumbnailUrl: target.displayAvatarURL({ size: 256, extension: "png" }),
      footer: guild.name,
    };

    await interaction.reply(
      ephemeralCard(makeCard("info", "Wallet", body, options)),
    );
  },
};
