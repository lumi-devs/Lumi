import { defineModule } from "@lumi/module-kit";
import { rolemenuCommand } from "./commands/index.js";
import { RoleMenusConfigSchema } from "./config.js";
import { roleMenuComponent } from "./listeners.js";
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
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      const groups = await services.db.roleMenus.listGroups(guildId);
      const records: Array<{
        groupId: string;
        groupName: string;
        roleId: string;
        expiresAt: Date;
      }> = [];
      for (const group of groups) {
        const tempRoles = await services.db.roleMenus
          .listGroupTempRoles(group.id, 1_000)
          .catch(() => []);
        for (const row of tempRoles) {
          if (row.userId === userId) {
            records.push({
              groupId: group.id,
              groupName: group.name,
              roleId: row.roleId,
              expiresAt: row.expiresAt,
            });
          }
        }
      }
      return records;
    },
    async deleteUserData(services, guildId, userId) {
      const groups = await services.db.roleMenus.listGroups(guildId);
      let deleted = 0;
      for (const group of groups) {
        const tempRoles = await services.db.roleMenus
          .listGroupTempRoles(group.id, 1_000)
          .catch(() => []);
        for (const row of tempRoles) {
          if (row.userId !== userId) continue;
          const res = await services.db.roleMenus.deleteTempRole(
            guildId,
            userId,
            row.roleId,
          );
          deleted += res.count;
        }
      }
      return { deleted };
    },
  },
  commands: [rolemenuCommand],
  components: [roleMenuComponent],
  listeners: [reactionAddListener, reactionRemoveListener],
  tasks: [tempRoleSweep, reactionSweep],
  async onLoad(services) {
    services.observability.logger.info("[role-menus] Module loaded");
    return registerRoleMenuRoutes(services);
  },
});

export default RoleMenusMenuModule;
