import { createActionButton } from "@lumi/ui";
import { ButtonStyle, type ModalSubmitInteraction } from "discord.js";
import {
  handleRoleMenusAction,
  handleRoleMenusModal,
} from "../../../modules/role-menus/menu/admin.js";
import {
  handleAutoroleAction,
  handleAutoroleModal,
} from "../../../modules/roles/autorole/admin.js";
import {
  handleVoiceRolesAction,
  handleVoiceRolesModal,
} from "../../../modules/roles/voiceroles/admin.js";
import {
  handleTempVcGeneratorModal,
  handleTempVcModuleAction,
} from "../../../modules/utility/tempvc/admin.js";
import type { BotServices } from "../../core/contracts.js";
import type { ModuleActionParams, PanelInteraction } from "./common.js";
import { adminRegistry } from "./registry.js";

let registered = false;

interface PrefixedContributionConfig {
  moduleName: string;
  actionId: string;
  prefix: string;
  label: string;
  emoji: string;
  onAction: (
    interaction: PanelInteraction,
    services: BotServices,
    params: ModuleActionParams,
  ) => Promise<boolean>;
  onModal: (
    interaction: ModalSubmitInteraction,
    services: BotServices,
    guildId: string,
    parts: string[],
  ) => Promise<boolean>;
}

function registerPrefixedContribution(config: PrefixedContributionConfig): void {
  adminRegistry.register({
    moduleName: config.moduleName,
    getButtons: (safePage: number) => [
      createActionButton({
        customId: `lumi:${config.actionId}:${safePage}`,
        label: config.label,
        emoji: config.emoji,
        style: ButtonStyle.Primary,
      }),
    ],
    handleAction: (interaction, services, params) => {
      const { action } = params;
      if (action === config.actionId || action.startsWith(config.prefix)) {
        return config.onAction(interaction, services, params);
      }
      return Promise.resolve(false);
    },
    handleModal: (interaction, services, guildId, parts) => {
      const action = parts[1];
      if (action?.startsWith(config.prefix)) {
        return config.onModal(interaction, services, guildId, parts);
      }
      return Promise.resolve(false);
    },
  });
}

const PrefixedContributions: readonly PrefixedContributionConfig[] = [
  {
    moduleName: "autorole",
    actionId: "autorole",
    prefix: "ar",
    label: "Manage",
    emoji: "🚪",
    onAction: handleAutoroleAction,
    onModal: handleAutoroleModal,
  },
  {
    moduleName: "voiceroles",
    actionId: "voiceroles",
    prefix: "vr",
    label: "Mappings",
    emoji: "🔊",
    onAction: handleVoiceRolesAction,
    onModal: handleVoiceRolesModal,
  },
  {
    moduleName: "role-menus",
    actionId: "rolemenus",
    prefix: "rm",
    label: "Manage Menus",
    emoji: "🎭",
    onAction: handleRoleMenusAction,
    onModal: handleRoleMenusModal,
  },
];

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

  for (const config of PrefixedContributions) {
    registerPrefixedContribution(config);
  }
}

// Auto-register on import
ensureAdminContributions();
