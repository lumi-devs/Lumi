import type { BotServices } from "../../../core/contracts.js";
import type { ModuleActionParams, PanelInteraction } from "../common.js";
import { adminRegistry } from "../registry.js";
import "../contributions.js";

export async function handleRolesModuleAction(
  interaction: PanelInteraction,
  services: BotServices,
  params: ModuleActionParams,
): Promise<boolean> {
  return adminRegistry.handleAction(interaction, services, params);
}
