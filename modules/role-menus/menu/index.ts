import { defineModule } from "@lumi/module-kit";
import { rolemenuCommand } from "./commands/index.js";
import { RoleMenusConfigSchema } from "./config.js";
import { roleMenuInteractionListener } from "./listeners.js";
import { registerRoleMenuRoutes } from "./rpc.js";
import { tempRoleSweep } from "./temp-roles.js";

const RoleMenusMenuModule = defineModule({
  name: "role-menus",
  displayName: "Role Menus",
  emoji: "🎭",
  description:
    "Create and post self-service role menus with optional temporary roles",
  version: "2.0.0",
  config: RoleMenusConfigSchema,
  commands: [rolemenuCommand],
  listeners: [roleMenuInteractionListener],
  tasks: [tempRoleSweep],
  async onLoad(services) {
    services.observability.logger.info("[role-menus] Module loaded");
    return registerRoleMenuRoutes(services);
  },
  async onUnload(services) {
    services.observability.logger.info("[role-menus] Module unloaded");
  },
});

export default RoleMenusMenuModule;
