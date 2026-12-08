import type { CommandDefinition } from "@lumi/module-kit";
import {
  ephemeralCard,
  makeCard,
  mediaCard,
  type RenderedImage,
  renderAttachment,
  renderImage,
} from "@lumi/ui";
import { SlashCommandBuilder } from "discord.js";
import type { BalanceCardData } from "../balanceCard.js";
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

    const cardData: BalanceCardData = {
      username: target.username,
      avatarUrl: target.displayAvatarURL({ size: 256, extension: "png" }),
      balance: user.balance.toString(),
      bankBalance: user.bankBalance.toString(),
      currencySymbol: symbol,
      currencyName: config.currencyName,
      totalEarned: user.totalEarned.toString(),
      totalSpent: user.totalSpent.toString(),
    };

    let rendered: RenderedImage | null = null;
    try {
      const { generateBalanceCard } = await import("../balanceCard.js");
      rendered = await renderImage(await generateBalanceCard(cardData), {
        name: "balance",
      });
    } catch (error) {
      services.observability?.logger?.warn?.(
        "[economy] balance card generation failed",
        { error },
      );
    }

    if (rendered) {
      await interaction.reply({
        ...ephemeralCard(
          mediaCard("Wallet", body, rendered.reference, [], options),
        ),
        files: [renderAttachment(rendered)],
      });
      return;
    }

    await interaction.reply(
      ephemeralCard(makeCard("info", "Wallet", body, options)),
    );
  },
};
