import { ButtonStyle } from "discord.js";
import { createActionButton } from "@lumi/ui";
import { adminRegistry } from "./registry.js";
import {
  handleAutoroleAction,
  handleAutoroleModal,
} from "../../../modules/roles/autorole/admin.js";
import {
  handleVoiceRolesAction,
  handleVoiceRolesModal,
} from "../../../modules/roles/voiceroles/admin.js";
import {
  handleRoleMenusAction,
  handleRoleMenusModal,
} from "../../../modules/role-menus/menu/admin.js";
import {
  handleTempVcGeneratorModal,
  handleTempVcModuleAction,
} from "../../../modules/utility/tempvc/admin.js";

let registered = false;

export function ensureAdminContributions(): void {
  if (registered) return;
  registered = true;

  adminRegistry.register({
    moduleName: "tempvc",
    getButtons: (safePage: number) => [
      createActionButton({
        customId: `lumi:tempvcgens:${safePage}`,
        label: "Generators",
        emoji: "🔊",
        style: ButtonStyle.Secondary,
      }),
    ],
    handleAction: (interaction, services, params) =>
      handleTempVcModuleAction(interaction, services, params),
    handleModal: async (interaction, services, guildId, parts) => {
      const action = parts[1];
      if (action === "tempvcgenrename" || action === "tempvcgenlimit") {
        const [, , generatorId, pageIndex] = parts;
        await handleTempVcGeneratorModal(
          interaction,
          services,
          guildId,
          action,
          generatorId,
          Number(pageIndex) || 0,
        );
        return true;
      }
      return false;
    },
  });

  adminRegistry.register({
    moduleName: "autorole",
    getButtons: (safePage: number) => [
      createActionButton({
        customId: `lumi:autorole:${safePage}`,
        label: "Manage",
        emoji: "🚪",
        style: ButtonStyle.Primary,
      }),
    ],
    handleAction: (interaction, services, params) => {
      const { action } = params;
      if (action === "autorole" || action.startsWith("ar")) {
        return handleAutoroleAction(interaction, services, params);
      }
      return Promise.resolve(false);
    },
    handleModal: (interaction, services, guildId, parts) => {
      const action = parts[1];
      if (action?.startsWith("ar")) {
        return handleAutoroleModal(interaction, services, guildId, parts);
      }
      return Promise.resolve(false);
    },
  });

  adminRegistry.register({
    moduleName: "voiceroles",
    getButtons: (safePage: number) => [
      createActionButton({
        customId: `lumi:voiceroles:${safePage}`,
        label: "Mappings",
        emoji: "🔊",
        style: ButtonStyle.Primary,
      }),
    ],
    handleAction: (interaction, services, params) => {
      const { action } = params;
      if (action === "voiceroles" || action.startsWith("vr")) {
        return handleVoiceRolesAction(interaction, services, params);
      }
      return Promise.resolve(false);
    },
    handleModal: (interaction, services, guildId, parts) => {
      const action = parts[1];
      if (action?.startsWith("vr")) {
        return handleVoiceRolesModal(interaction, services, guildId, parts);
      }
      return Promise.resolve(false);
    },
  });

  adminRegistry.register({
    moduleName: "role-menus",
    getButtons: (safePage: number) => [
      createActionButton({
        customId: `lumi:rolemenus:${safePage}`,
        label: "Manage Menus",
        emoji: "🎭",
        style: ButtonStyle.Primary,
      }),
    ],
    handleAction: (interaction, services, params) => {
      const { action } = params;
      if (action === "rolemenus" || action.startsWith("rm")) {
        return handleRoleMenusAction(interaction, services, params);
      }
      return Promise.resolve(false);
    },
    handleModal: (interaction, services, guildId, parts) => {
      const action = parts[1];
      if (action?.startsWith("rm")) {
        return handleRoleMenusModal(interaction, services, guildId, parts);
      }
      return Promise.resolve(false);
    },
  });
}

// Auto-register on import
ensureAdminContributions();
