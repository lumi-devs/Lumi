import type { ButtonBuilder, ModalSubmitInteraction } from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import type { ModuleActionParams, PanelInteraction } from "./common.js";

export interface AdminContribution {
  readonly moduleName: string;
  readonly getButtons?: (safePage: number) => ButtonBuilder[];
  readonly handleAction?: (
    interaction: PanelInteraction,
    services: BotServices,
    params: ModuleActionParams,
  ) => Promise<boolean>;
  readonly handleModal?: (
    interaction: ModalSubmitInteraction,
    services: BotServices,
    guildId: string,
    parts: string[],
  ) => Promise<boolean>;
}

export class AdminRegistry {
  private readonly contributions = new Map<string, AdminContribution>();

  register(contribution: AdminContribution): void {
    this.contributions.set(contribution.moduleName, contribution);
  }

  getButtons(moduleName: string, safePage: number): ButtonBuilder[] {
    const contribution = this.contributions.get(moduleName);
    return contribution?.getButtons ? contribution.getButtons(safePage) : [];
  }

  async handleAction(
    interaction: PanelInteraction,
    services: BotServices,
    params: ModuleActionParams,
  ): Promise<boolean> {
    for (const contribution of this.contributions.values()) {
      if (contribution.handleAction) {
        const handled = await contribution.handleAction(
          interaction,
          services,
          params,
        );
        if (handled) return true;
      }
    }
    return false;
  }

  async handleModal(
    interaction: ModalSubmitInteraction,
    services: BotServices,
    guildId: string,
    parts: string[],
  ): Promise<boolean> {
    for (const contribution of this.contributions.values()) {
      if (contribution.handleModal) {
        const handled = await contribution.handleModal(
          interaction,
          services,
          guildId,
          parts,
        );
        if (handled) return true;
      }
    }
    return false;
  }
}

export const adminRegistry = new AdminRegistry();
