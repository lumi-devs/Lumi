import type {
  CommandDefinition,
  EconomyFailureReason,
  ModuleServices,
} from "@lumi/module-kit";
import {
  type CardSection,
  ephemeralCard,
  makeErrorCard,
  makeSuccessCard,
} from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  SlashCommandBuilder,
} from "discord.js";
import { bankGuard, type EconomyConfig, getEconomyConfig } from "../config.js";
import { formatMoney, requireGuild } from "../format.js";
import { depositToBank, getOrCreateUser, withdrawFromBank } from "../store.js";
import { executeBalance } from "./balance.js";
import { executeLeaderboard } from "./leaderboard.js";
import { executePay } from "./transfer.js";

const failureMessages: Record<EconomyFailureReason, string> = {
  invalid_amount: "That amount is not valid.",
  invalid_recipient: "That recipient is not valid.",
  below_minimum: "That amount is below the minimum.",
  above_maximum: "That amount is above the maximum.",
  transfer_cap_exceeded: "That amount exceeds the limit.",
  daily_cap_exceeded: "You have reached the daily limit.",
  insufficient_funds: "Insufficient funds.",
};

function bankLimits(config: EconomyConfig, symbol: string): string {
  const limits = [
    config.bankMin > 0 ? `min ${formatMoney(symbol, config.bankMin)}` : null,
    config.bankMax > 0 ? `max ${formatMoney(symbol, config.bankMax)}` : null,
    config.bankDailyCap > 0
      ? `daily ${formatMoney(symbol, config.bankDailyCap)}`
      : null,
  ].filter((entry): entry is string => entry !== null);
  return limits.length > 0 ? limits.join(" · ") : "No limits set";
}

function balanceSections(
  amount: bigint,
  wallet: bigint,
  bank: bigint,
  symbol: string,
): CardSection[] {
  return [
    {
      label: "Transfer",
      rows: [
        { label: "Amount", value: formatMoney(symbol, amount) },
        { label: "Wallet", value: formatMoney(symbol, wallet) },
        { label: "Bank", value: formatMoney(symbol, bank) },
      ],
    },
  ];
}

async function executeDeposit(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const amount = BigInt(interaction.options.getInteger("amount", true));
    const guildId = guild.id;
    const userId = interaction.user.id;
    const config = await getEconomyConfig(services, guildId);
    const symbol = config.currencySymbol;

    const user = await getOrCreateUser(services, guildId, userId, config);
    const result = await depositToBank(
      services,
      guildId,
      userId,
      amount,
      bankGuard(config),
    );

    if (!result.ok) {
      const insufficient = result.reason === "insufficient_funds";
      const short = amount > user.balance ? amount - user.balance : 0n;
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            insufficient ? "Not enough funds" : "Deposit blocked",
            [
              {
                rows: [
                  ...(insufficient
                    ? [
                        {
                          label: "Wallet",
                          value: formatMoney(symbol, user.balance),
                        },
                        { label: "Needed", value: formatMoney(symbol, amount) },
                        {
                          label: "Short by",
                          value: formatMoney(symbol, short),
                        },
                        "**Next** — Earn more with `/earn work` or `/earn daily`, then deposit again.",
                      ]
                    : [
                        {
                          label: "Tried",
                          value: formatMoney(symbol, amount),
                        },
                        failureMessages[result.reason ?? "invalid_amount"],
                        {
                          label: "Limits",
                          value: bankLimits(config, symbol),
                        },
                        "**Next** — Run `/bank deposit` with an amount inside the limits.",
                      ]),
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
        makeSuccessCard(
          "Deposited",
          balanceSections(
            amount,
            result.balance?.balance ?? 0n,
            result.balance?.bankBalance ?? 0n,
            symbol,
          ),
        ),
      ),
    );
}

async function executeWithdraw(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const amount = BigInt(interaction.options.getInteger("amount", true));
    const guildId = guild.id;
    const userId = interaction.user.id;
    const config = await getEconomyConfig(services, guildId);
    const symbol = config.currencySymbol;

    const user = await getOrCreateUser(services, guildId, userId, config);
    const result = await withdrawFromBank(
      services,
      guildId,
      userId,
      amount,
      bankGuard(config),
    );

    if (!result.ok) {
      const insufficient = result.reason === "insufficient_funds";
      const short =
        amount > user.bankBalance ? amount - user.bankBalance : 0n;
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            insufficient ? "Not enough in the bank" : "Withdrawal blocked",
            [
              {
                rows: [
                  ...(insufficient
                    ? [
                        {
                          label: "Bank",
                          value: formatMoney(symbol, user.bankBalance),
                        },
                        { label: "Needed", value: formatMoney(symbol, amount) },
                        {
                          label: "Short by",
                          value: formatMoney(symbol, short),
                        },
                        "**Next** — Deposit more or withdraw a smaller amount.",
                      ]
                    : [
                        {
                          label: "Tried",
                          value: formatMoney(symbol, amount),
                        },
                        failureMessages[result.reason ?? "invalid_amount"],
                        {
                          label: "Limits",
                          value: bankLimits(config, symbol),
                        },
                        "**Next** — Run `/bank withdraw` with an amount inside the limits.",
                      ]),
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
        makeSuccessCard(
          "Withdrawn",
          balanceSections(
            amount,
            result.balance?.balance ?? 0n,
            result.balance?.bankBalance ?? 0n,
            symbol,
          ),
        ),
      ),
    );
}

export const bankDef: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("bank")
    .setDescription("Manage your balance, bank, payments, and leaderboard")
    .addSubcommand((sub) =>
      sub
        .setName("balance")
        .setDescription("Check your or another user's balance")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("User to check")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("deposit")
        .setDescription("Deposit money to bank")
        .addIntegerOption((option) =>
          option
            .setName("amount")
            .setDescription("Amount to deposit")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("withdraw")
        .setDescription("Withdraw money from bank")
        .addIntegerOption((option) =>
          option
            .setName("amount")
            .setDescription("Amount to withdraw")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("pay")
        .setDescription("Transfer money to another user")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("User to pay")
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName("amount")
            .setDescription("Amount to transfer")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("top")
        .setDescription("View the richest users")
        .addIntegerOption((option) =>
          option
            .setName("page")
            .setDescription("Page number")
            .setMinValue(1)
            .setRequired(false),
        ),
    ),
  async execute(interaction, services) {
    switch (interaction.options.getSubcommand()) {
      case "balance":
        await executeBalance(interaction, services);
        return;
      case "deposit":
        await executeDeposit(interaction, services);
        return;
      case "withdraw":
        await executeWithdraw(interaction, services);
        return;
      case "pay":
        await executePay(interaction, services);
        return;
      case "top":
        await executeLeaderboard(interaction, services);
        return;
      default:
        return;
    }
  },
};
