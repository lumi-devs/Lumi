import { defineModule, type ModuleDefinition } from "@lumi/module-kit";
import { getStoredJson } from "../../shared/security.js";
import { automodCommand } from "./commands.js";
import { AutomodConfigSchema } from "./config.js";
import { AutomodModuleName } from "./constants.js";
import { clearUserHeat, heatKey } from "./heat.js";
import { onMessageListener } from "./message.js";
import { registerAutomodExemption, shopExemptionKey } from "./shopPerks.js";

const automodModule: ModuleDefinition = defineModule({
  name: AutomodModuleName,
  displayName: "Automod",
  emoji: "🤖",
  description:
    "Heat-based automod with 9 filters, per-rule actions, dry-run previews, and permit-based immunity",
  version: "2.1.0",
  config: AutomodConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      const [shopExemption, heat] = await Promise.all([
        services.data.guild(guildId).get(shopExemptionKey(userId)),
        getStoredJson(services, heatKey(guildId, userId)),
      ]);
      return { shopExemption: shopExemption ?? null, heat: heat ?? null };
    },
    async deleteUserData(services, guildId, userId) {
      const [exemption, heatCleared] = await Promise.all([
        services.data.guild(guildId).get(shopExemptionKey(userId)),
        clearUserHeat(services, guildId, userId),
      ]);
      if (exemption) {
        await services.data.guild(guildId).delete(shopExemptionKey(userId));
      }
      return { deleted: (exemption ? 1 : 0) + (heatCleared ? 1 : 0) };
    },
  },
  commands: [automodCommand],
  listeners: [onMessageListener],
  permitNodes: ["admin.config", "automod.bypass"],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info(`[${AutomodModuleName}] Module loaded`);
    return registerAutomodExemption(services);
  },
  async onUnload(services) {
    services.observability.logger.info(`[${AutomodModuleName}] Module unloaded`);
  },
});

export default automodModule;

export type { AutomodConfig } from "./config.js";
