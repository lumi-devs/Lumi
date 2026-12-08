import type {
  CommandDefinition,
  EconomyFailureReason,
  EconomyOperationResult,
} from "@lumi/module-kit";
import { ephemeralCard, makeErrorCard, makeSuccessCard } from "@lumi/ui";
import { SlashCommandBuilder } from "discord.js";
import { getEconomyConfig, transferGuard } from "../config.js";
import { formatMoney, requireGuild } from "../format.js";
import { getOrCreateUser } from "../store.js";

const failureMessages: Record<EconomyFailureReason, string> = {
  invalid_amount: "That amount is not valid.",
  invalid_recipient: "That recipient is not valid.",
  below_minimum: "That amount is below the minimum transfer.",
  above_maximum: "That amount is above the maximum transfer.",
  transfer_cap_exceeded: "That amount exceeds the per-transfer limit.",
  daily_cap_exceeded: "You have reached the daily transfer limit.",
  insufficient_funds: "Insufficient funds.",
};

function transferLimits(
  config: Awaited<ReturnType<typeof getEconomyConfig>>,
  symbol: string,
): string {
  const tax = Number((config.taxRate * 100).toFixed(2));
  return [
    `min ${formatMoney(symbol, config.transferMin)}`,
    config.transferMax > 0
      ? `max ${formatMoney(symbol, config.transferMax)}`
      : "no max",
    config.transferDailyCap > 0
      ? `daily ${formatMoney(symbol, config.transferDailyCap)}`
      : "no daily cap",
    tax > 0 ? `${tax}% tax` : "no tax",
  ].join(" · ");
}

export const transferDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("pay")
    .setDescription("Transfer money to another user")
    .addUserOption((option) =>
      option.setName("user").setDescription("User to pay").setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("amount")
        .setDescription("Amount to transfer")
        .setMinValue(1)
        .setRequired(true),
    ),
  async execute(interaction, services) {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const target = interaction.options.getUser("user", true);
    const amount = BigInt(interaction.options.getInteger("amount", true));
    const guildId = guild.id;
    const userId = interaction.user.id;
    const config = await getEconomyConfig(services, guildId);
    const symbol = config.currencySymbol;

    if (target.id === userId) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Cannot pay yourself",
            "Choose another member with `/pay`.",
          ),
        ),
      );
      return;
    }
    if (target.bot) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Cannot pay bots",
            "Choose a member instead of a bot.",
          ),
        ),
      );
      return;
    }

    await getOrCreateUser(services, guildId, userId, config);
    const fee =
      (amount * BigInt(Math.floor(config.taxRate * 10_000))) / 10_000n;

    let result: EconomyOperationResult;
    try {
      result = await services.db.economy.transfer({
        guildId,
        fromUserId: userId,
        toUserId: target.id,
        amount,
        guard: transferGuard(config, fee),
        outDescription: `Paid ${target.tag}`,
        inDescription: `Received from ${interaction.user.tag}`,
        feeDescription: "Transfer tax",
      });
    } catch (error) {
      services.observability?.logger?.error?.("[economy] transfer failed", {
        error,
        guildId,
        userId,
        targetId: target.id,
      });
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Payment failed",
            "The transfer could not be completed. No money was moved.",
          ),
        ),
      );
      return;
    }

    if (!result.ok) {
      const balance = await services.db.economy.getBalance(
        guildId,
        userId,
      );
      const wallet = balance?.balance ?? 0n;
      const short = amount > wallet ? amount - wallet : 0n;
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            result.reason === "insufficient_funds"
              ? "Not enough funds"
              : "Payment blocked",
            [
              {
                rows:
                  result.reason === "insufficient_funds"
                    ? [
                        { label: "Wallet", value: formatMoney(symbol, wallet) },
                        { label: "Needed", value: formatMoney(symbol, amount) },
                        {
                          label: "Short by",
                          value: formatMoney(symbol, short),
                        },
                        "**Next** — Earn more with `/work` or `/daily`, then pay again.",
                      ]
                    : [
                        failureMessages[result.reason ?? "invalid_amount"],
                        {
                          label: "Limits",
                          value: transferLimits(config, symbol),
                        },
                        "**Next** — Adjust the amount and run `/pay` again.",
                      ],
              },
            ],
          ),
        ),
      );
      return;
    }

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Payment sent", [
          {
            rows: [
              { label: "Recipient", value: `<@${target.id}>` },
              { label: "Sent", value: formatMoney(symbol, amount) },
              ...(result.fee > 0n
                ? [
                    { label: "Tax", value: formatMoney(symbol, result.fee) },
                    {
                      label: "Received",
                      value: formatMoney(symbol, result.netAmount),
                    },
                  ]
                : []),
            ],
          },
        ]),
      ),
    );
  },
};
