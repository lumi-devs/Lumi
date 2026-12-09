import { defineModule, type ModuleDefinition } from "@lumi/module-kit";
import { automodCommand } from "./commands.js";
import { AutomodConfigSchema } from "./config.js";
import { AutomodModuleName } from "./constants.js";
import { onMessageListener } from "./message.js";
import { registerAutomodExemption } from "./shopPerks.js";

const automodModule: ModuleDefinition = defineModule({
  name: AutomodModuleName,
  displayName: "Automod",
  emoji: "🤖",
  description:
    "Heat-based automod with 13 filters, per-rule actions, dry-run previews, and permit-based immunity",
  version: "2.1.0",
  config: AutomodConfigSchema,
  commands: [automodCommand],
  listeners: [onMessageListener],
  permitNodes: ["admin.config", "automod.bypass", "security.automod.bypass"],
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
