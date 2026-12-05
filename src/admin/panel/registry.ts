import type { ButtonBuilder, ModalSubmitInteraction } from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import type { ModuleActionParams, PanelInteraction } from "./common.js";
import type { ModuleAdminDefinition, ModuleServices } from "@lumi/module-kit";
import { servicesForModule } from "../../core/modules.js";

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

function moduleServicesFor(
  services: BotServices,
  moduleName: string,
): ModuleServices {
  return servicesForModule(services, moduleName);
}

export class AdminRegistry {
  private readonly contributions = new Map<string, AdminContribution>();
  private readonly moduleAdmins = new Map<string, ModuleAdminDefinition>();

  register(contribution: AdminContribution): void {
    this.contributions.set(contribution.moduleName, contribution);
  }

  registerModuleAdmin(moduleName: string, admin: ModuleAdminDefinition): void {
    if (!admin) return;
    this.moduleAdmins.set(moduleName, admin);
  }

  getButtons(moduleName: string, safePage: number): ButtonBuilder[] {
    const contribution = this.contributions.get(moduleName);
    if (contribution?.getButtons) return contribution.getButtons(safePage);

    const admin = this.moduleAdmins.get(moduleName);
    if (admin?.getButtons) {
      const services = moduleServicesFor({} as BotServices, moduleName);
      return admin.getButtons(services);
    }
    return [];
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

    const admin = this.moduleAdmins.get(params.target);
    if (admin?.handleAction) {
      if (interaction.isButton() || interaction.isAnySelectMenu()) {
        const moduleServices = moduleServicesFor(services, params.target);
        return admin.handleAction(interaction, moduleServices, params);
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

    const moduleName = parts[1];
    const admin = this.moduleAdmins.get(moduleName);
    if (admin?.handleModal) {
      const moduleServices = moduleServicesFor(services, moduleName);
      return admin.handleModal(interaction, moduleServices, guildId, parts);
    }
    return false;
  }
}

export const adminRegistry = new AdminRegistry();
