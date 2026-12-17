import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { ephemeralCard, makeErrorCard, makeSuccessCard } from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  SlashCommandBuilder,
} from "discord.js";
import { type EconomyConfig, getEconomyConfig } from "../config.js";
import { claimDailyReward, type MemberRolePosition } from "../dailyBonus.js";
import { formatMoney, requireGuild } from "../format.js";
import {
  addBalance,
  claimReward,
  getOrCreateUser,
  type RewardField,
} from "../store.js";

const WeeklyCooldownMs = 7 * 24 * 60 * 60 * 1000;

interface RewardDefinition {
  label: string;
  field: RewardField;
  cooldownMs: number;
  amount: (config: EconomyConfig) => number;
  type: string;
  description: string;
}

function capitalize(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

async function claimFixedReward(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  services: ModuleServices,
  reward: RewardDefinition,
): Promise<void> {
  const guild = await requireGuild(interaction);
  if (!guild) return;

  const guildId = guild.id;
  const userId = interaction.user.id;
  const config = await getEconomyConfig(services, guildId);
  const user = await getOrCreateUser(services, guildId, userId, config);
  const now = new Date();
  const lastClaim = user[reward.field];

  if (lastClaim) {
    const nextAt = new Date(new Date(lastClaim).getTime() + reward.cooldownMs);
    if (nextAt.getTime() > now.getTime()) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Already claimed", [
            {
              rows: [
                `Your ${reward.label} is still on cooldown.`,
                {
                  label: `Next ${reward.label}`,
                  value: `<t:${Math.floor(nextAt.getTime() / 1000)}:R>`,
                },
                `**Next** — Run \`/earn ${reward.label}\` again once it is ready.`,
              ],
            },
          ]),
        ),
      );
      return;
    }
  }

  const claimed = await claimReward(
    services,
    guildId,
    userId,
    reward.field,
    reward.cooldownMs,
    now,
  );
  if (!claimed) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Already claimed", [
          {
            rows: [
              `Another claim for your ${reward.label} is already in progress.`,
              {
                label: `Next ${reward.label}`,
                value: `<t:${Math.floor((now.getTime() + reward.cooldownMs) / 1000)}:R>`,
              },
              `**Next** — Run \`/earn ${reward.label}\` again once it is ready.`,
            ],
          },
        ]),
      ),
    );
    return;
  }

  const rewardAmount = BigInt(reward.amount(config));
  await addBalance(
    services,
    guildId,
    userId,
    rewardAmount,
    reward.type,
    reward.description,
  );

  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(`${capitalize(reward.label)} claimed`, [
        {
          rows: [
            {
              label: "Reward",
              value: formatMoney(config.currencySymbol, rewardAmount),
            },
            {
              label: `Next ${reward.label}`,
              value: `<t:${Math.floor((now.getTime() + reward.cooldownMs) / 1000)}:R>`,
            },
          ],
        },
      ]),
    ),
  );
}

function memberRolePositions(
  interaction: Parameters<CommandDefinition["execute"]>[0],
): MemberRolePosition[] {
  const member = interaction.member;
  if (!member || !("roles" in member)) return [];
  const roles = member.roles;
  if (Array.isArray(roles)) {
    return roles.map((roleId) => ({
      id: roleId,
      position: interaction.guild?.roles.cache.get(roleId)?.position ?? 0,
    }));
  }
  return [...roles.cache.values()].map((role) => ({
    id: role.id,
    position: role.position,
  }));
}

async function executeDaily(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const guildId = guild.id;
    const userId = interaction.user.id;
    const config = await getEconomyConfig(services, guildId);
    await getOrCreateUser(services, guildId, userId, config);

    const result = await claimDailyReward(
      services,
      guildId,
      userId,
      config,
      memberRolePositions(interaction),
    );
    if (!result.claimed) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Already claimed", [
            {
              rows: [
                "Your daily is still on cooldown.",
                {
                  label: "Next daily",
                  value: `<t:${Math.floor(result.nextAt.getTime() / 1000)}:R>`,
                },
                "**Next** — Run `/earn daily` again once it is ready.",
              ],
            },
          ]),
        ),
      );
      return;
    }

    const symbol = config.currencySymbol;
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Daily claimed", [
          {
            rows: [
              { label: "Base reward", value: formatMoney(symbol, result.base) },
              ...(result.bonus
                ? [
                    {
                      label: "Role bonus",
                      value: `${formatMoney(symbol, result.bonus.amount)} (<@&${result.bonus.roleId}>)`,
                    },
                  ]
                : []),
              {
                label: "Total",
                value: formatMoney(
                  symbol,
                  result.base + (result.bonus?.amount ?? 0n),
                ),
              },
              {
                label: "Next daily",
                value: `<t:${Math.floor(result.nextAt.getTime() / 1000)}:R>`,
              },
            ],
          },
        ]),
      ),
    );
}

async function executeWeekly(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  await claimFixedReward(interaction, services, {
    label: "weekly",
    field: "lastWeeklyAt",
    cooldownMs: WeeklyCooldownMs,
    amount: (config) => config.weeklyAmount,
    type: "weekly",
    description: "Weekly reward",
  });
}

async function executeWork(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const guildId = guild.id;
    const userId = interaction.user.id;
    const config = await getEconomyConfig(services, guildId);
    const user = await getOrCreateUser(services, guildId, userId, config);
    const now = new Date();
    const cooldownMs = config.workCooldown * 1000;

    if (user.lastWorkAt) {
      const nextAt = new Date(new Date(user.lastWorkAt).getTime() + cooldownMs);
      if (nextAt.getTime() > now.getTime()) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard("Work is on cooldown", [
              {
                rows: [
                  "You already worked a shift recently.",
                  {
                    label: "Next shift",
                    value: `<t:${Math.floor(nextAt.getTime() / 1000)}:R>`,
                  },
                  "**Next** — Run `/earn work` again when the cooldown ends.",
                ],
              },
            ]),
          ),
        );
        return;
      }
    }

    const claimed = await claimReward(
      services,
      guildId,
      userId,
      "lastWorkAt",
      cooldownMs,
      now,
    );
    if (!claimed) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Work is on cooldown", [
            {
              rows: [
                "Another shift is already being recorded.",
                {
                  label: "Next shift",
                  value: `<t:${Math.floor((now.getTime() + cooldownMs) / 1000)}:R>`,
                },
                "**Next** — Run `/earn work` again when the cooldown ends.",
              ],
            },
          ]),
        ),
      );
      return;
    }

    const maxPay = Math.max(config.workMinPay, config.workMaxPay);
    const amount = BigInt(
      Math.floor(Math.random() * (maxPay - config.workMinPay + 1)) +
        config.workMinPay,
    );
    await addBalance(services, guildId, userId, amount, "work", "Worked");

    const balance = await services.db.economy.getBalance(guildId, userId);
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Shift complete", [
          {
            rows: [
              {
                label: "Earned",
                value: formatMoney(config.currencySymbol, amount),
              },
              {
                label: "Wallet",
                value: formatMoney(
                  config.currencySymbol,
                  balance?.balance ?? amount,
                ),
              },
              {
                label: "Next shift",
                value: `<t:${Math.floor((now.getTime() + cooldownMs) / 1000)}:R>`,
              },
            ],
          },
        ]),
      ),
    );
}

export const earnDef: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("earn")
    .setDescription("Earn currency through daily, weekly, and work rewards")
    .addSubcommand((sub) =>
      sub.setName("daily").setDescription("Claim your daily reward"),
    )
    .addSubcommand((sub) =>
      sub.setName("weekly").setDescription("Claim your weekly reward"),
    )
    .addSubcommand((sub) =>
      sub.setName("work").setDescription("Work for money"),
    ),
  async execute(interaction, services) {
    switch (interaction.options.getSubcommand()) {
      case "daily":
        await executeDaily(interaction, services);
        return;
      case "weekly":
        await executeWeekly(interaction, services);
        return;
      case "work":
        await executeWork(interaction, services);
        return;
      default:
        return;
    }
  },
};
