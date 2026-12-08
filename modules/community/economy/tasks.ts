import type { TaskDefinition } from "@lumi/module-kit";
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
