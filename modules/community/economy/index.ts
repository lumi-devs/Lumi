import { defineModule, type ModuleDefinition } from "@lumi/module-kit";
import { balanceDef } from "./commands/balance.js";
import { depositDef, withdrawDef } from "./commands/bank.js";
import { baltopComponent, leaderboardDef } from "./commands/leaderboard.js";
import { dailyDef, weeklyDef, workDef } from "./commands/rewards.js";
import { buyComponent, buyDef, shopDef } from "./commands/shop.js";
import { transferDef } from "./commands/transfer.js";
import { EconomyConfigSchema } from "./config.js";
import { EconomyModuleName } from "./constants.js";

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
    deleteUserData(services, guildId, userId) {
      return services.db.economy.deleteUserData(guildId, userId);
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
    shopDef,
    buyDef,
  ],
  listeners: [],
  components: [baltopComponent, buyComponent],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info("[economy] Module loaded");
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info("[economy] Module unloaded");
  },
});

export default economyModule;
