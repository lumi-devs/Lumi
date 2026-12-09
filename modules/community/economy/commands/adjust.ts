import { randomUUID } from "node:crypto";
import type { CommandDefinition } from "@lumi/module-kit";
import { ephemeralCard, makeErrorCard, makeInfoCard, makeSuccessCard } from "@lumi/ui";
import { SlashCommandBuilder } from "discord.js";
import {
  type AdjustAction,
  type AdjustResult,
  adjustBalance,
} from "../adjust.js";
import { getEconomyConfig } from "../config.js";
import { formatMoney, requireGuild } from "../format.js";

const FailureMessages: Record<
  Extract<AdjustResult, { ok: false }>["reason"],
  string
> = {
  invalid_amount: "The amount is invalid for that action.",
  invalid_reason: "A reason is required for audit purposes.",
  negative_balance: "Balances cannot be set below zero.",
  overflow: "That balance would exceed the maximum supported amount.",
  insufficient_funds: "The member does not have enough currency to remove.",
  operation_conflict:
    "That operation id was already used with different details. Use a new id.",
};

export const adjustDef: CommandDefinition = {
  guildOnly: true,
  requiresAdmin: true,
  data: new SlashCommandBuilder()
    .setName("economy")
    .setDescription("Manage the server economy")
    .addSubcommand((sub) =>
      sub
        .setName("adjust")
        .setDescription("Add, remove, or set a member's currency")
        .addStringOption((option) =>
          option
            .setName("action")
            .setDescription("How to change the balance")
            .setRequired(true)
            .addChoices(
              { name: "add", value: "add" },
              { name: "remove", value: "remove" },
              { name: "set", value: "set" },
            ),
        )
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Member whose balance changes")
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName("amount")
            .setDescription("Amount for the action")
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(Number.MAX_SAFE_INTEGER),
        )
        .addStringOption((option) =>
          option
            .setName("reason")
            .setDescription("Why this adjustment is being made")
            .setRequired(true)
            .setMaxLength(200),
        )
        .addStringOption((option) =>
          option
            .setName("operation_id")
            .setDescription("Idempotency key; reuse it to retry safely")
            .setRequired(false)
            .setMaxLength(64),
        ),
    ),
  async execute(interaction, services) {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    if (interaction.options.getSubcommand() !== "adjust") return;

    const action = interaction.options.getString(
      "action",
      true,
    ) as AdjustAction;
    const target = interaction.options.getUser("user", true);
    const amount = BigInt(interaction.options.getInteger("amount", true));
    const reason = interaction.options.getString("reason", true).trim();
    const operationId =
      interaction.options.getString("operation_id")?.trim() ||
      randomUUID();

    if (target.bot) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Cannot adjust bots",
            "Choose a member instead of a bot account.",
          ),
        ),
      );
      return;
    }

    const config = await getEconomyConfig(services, guild.id);
    const result = await adjustBalance(services, {
      guildId: guild.id,
      targetId: target.id,
      adminId: interaction.user.id,
      action,
      amount,
      reason,
      operationId,
      config,
    });

    if (!result.ok) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Adjustment rejected", FailureMessages[result.reason]),
        ),
      );
      return;
    }

    const symbol = config.currencySymbol;
    const rows = [
      { label: "Member", value: `<@${target.id}>` },
      { label: "Action", value: `${action} ${formatMoney(symbol, amount)}` },
      { label: "Before", value: formatMoney(symbol, result.balanceBefore) },
      { label: "After", value: formatMoney(symbol, result.balanceAfter) },
      { label: "Reason", value: reason },
      { label: "Operation", value: `\`${result.record.operationId}\`` },
    ];

    await interaction.reply(
      ephemeralCard(
        result.replayed
          ? makeInfoCard("Adjustment already applied", [
              { rows },
              {
                rows: [
                  "This operation id was replayed; no money moved twice.",
                ],
              },
            ])
          : makeSuccessCard("Balance adjusted", [{ rows }], {
              footer: `Adjustment by ${interaction.user.tag}`,
            }),
      ),
    );
  },
};
