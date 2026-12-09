import { defineModule, type ModuleDefinition } from "@lumi/module-kit";
import { provideEconomyCapability } from "./capability.js";
import { adjustDef } from "./commands/adjust.js";
import { balanceDef } from "./commands/balance.js";
import { depositDef, withdrawDef } from "./commands/bank.js";
import { baltopComponent, leaderboardDef } from "./commands/leaderboard.js";
import { lotteryDef } from "./commands/lottery.js";
import { dailyDef, weeklyDef, workDef } from "./commands/rewards.js";
import { buyComponent, buyDef, shopDef } from "./commands/shop.js";
import { shopAdminDef } from "./commands/shopAdmin.js";
import { transferDef } from "./commands/transfer.js";
import { EconomyConfigSchema } from "./config.js";
import { EconomyModuleName } from "./constants.js";
import { economyRpcRoutes } from "./rpc.js";
import { lotteryDrawSweep, shopLeaseSweep } from "./tasks.js";

const economyModule: ModuleDefinition = defineModule({
  name: EconomyModuleName,
  displayName: "Economy",
  emoji: "💰",
  description: "Currency, banking, rewards, and shop",
  version: "2.0.0",
  config: EconomyConfigSchema,
  dataLifecycle: {
    exportUserData(services, guildId, userId) {
      return services.db.economy.exportUserData(guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      const result = await services.db.economy.deleteUserData(guildId, userId);
      const memberDeleted = await services.data
        .member(guildId, userId)
        .clear();
      const store = services.data.guild(guildId);
      let storeDeleted = 0;
      for (const prefix of [
        `lease:${userId}:`,
        `perk:${userId}:`,
        `shop-count:${userId}:`,
      ]) {
        let after: string | undefined;
        do {
          const page = await store.list({
            prefix,
            limit: 100,
            ...(after !== undefined ? { after } : {}),
          });
          for (const row of page.rows) {
            await store.delete(row.key);
            storeDeleted += 1;
          }
          after = page.hasMore ? page.rows.at(-1)?.id : undefined;
        } while (after !== undefined);
      }
      return {
        deleted: result.deleted + memberDeleted + storeDeleted,
        anonymised: result.anonymised,
        notes: [...result.notes, `shopState=${memberDeleted + storeDeleted}`],
      };
    },
  },
  commands: [
    balanceDef,
    dailyDef,
    weeklyDef,
    workDef,
    transferDef,
    depositDef,
    withdrawDef,
    leaderboardDef,
    lotteryDef,
    shopDef,
    buyDef,
    shopAdminDef,
    adjustDef,
  ],
  listeners: [],
  components: [baltopComponent, buyComponent],
  tasks: [shopLeaseSweep, lotteryDrawSweep],
  rpcRoutes: economyRpcRoutes,
  async onLoad(services) {
    const dispose = provideEconomyCapability(services);
    return dispose ? [dispose] : [];
  },
});

export default economyModule;
