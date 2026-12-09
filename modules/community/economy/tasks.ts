import type { TaskDefinition } from "@lumi/module-kit";
import { getEconomyConfig } from "./config.js";
import { EconomyModuleName } from "./constants.js";
import { drawLottery } from "./lottery.js";
import { sweepShopLeases } from "./purchase.js";

export const shopLeaseSweep: TaskDefinition = {
  name: "shop-lease-sweep",
  cron: "*/5 * * * *",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      try {
        await sweepShopLeases(services, guild);
      } catch (error) {
        services.observability.logger.warn(
          "[economy] shop lease sweep failed for a guild",
          { error, guildId: guild.id },
        );
      }
    }
  },
};

export const lotteryDrawSweep: TaskDefinition = {
  name: "lottery-draw",
  cron: "*/5 * * * *",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      if (!services.modules.isEnabled(guild.id, EconomyModuleName)) continue;
      try {
        const config = await getEconomyConfig(services, guild.id);
        if (!config.lotteryEnabled) continue;
        await drawLottery(services, guild.id, config);
      } catch (error) {
        services.observability.logger.warn(
          "[economy] lottery draw failed for a guild",
          { error, guildId: guild.id },
        );
      }
    }
  },
};
