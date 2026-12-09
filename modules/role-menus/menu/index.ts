import { defineModule } from "@lumi/module-kit";
import { rolemenuCommand } from "./commands/index.js";
import { RoleMenusConfigSchema } from "./config.js";
import { roleMenuInteractionListener } from "./listeners.js";
import {
  reactionAddListener,
  reactionRemoveListener,
  reactionSweep,
} from "./reaction-listener.js";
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
  listeners: [
    roleMenuInteractionListener,
    reactionAddListener,
    reactionRemoveListener,
  ],
  tasks: [tempRoleSweep, reactionSweep],
  async onLoad(services) {
    services.observability.logger.info("[role-menus] Module loaded");
    return registerRoleMenuRoutes(services);
  },
});

export default RoleMenusMenuModule;
