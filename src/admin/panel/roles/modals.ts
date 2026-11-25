import type { ModalSubmitInteraction } from "discord.js";
import type { BotServices } from "../../../core/contracts.js";
import { adminRegistry } from "../registry.js";
import "../contributions.js";

export async function handleRolesModuleModal(
  interaction: ModalSubmitInteraction,
  services: BotServices,
  guildId: string,
  parts: string[],
): Promise<boolean> {
  return adminRegistry.handleModal(interaction, services, guildId, parts);
}
