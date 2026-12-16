import {
  hasAdminAccess,
  roleIdsFrom,
} from "@lumi/permits";
import { ephemeralCard, makeErrorCard } from "@lumi/ui";
import type { ModalSubmitInteraction } from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import { getOwnerPolicy } from "../../core/ownerPolicy.js";
import { handleAddonInteraction } from "./addons.js";
import { handleBrandingAction, handleBrandingModal } from "./branding.js";
import {
  type MessageModalSubmit,
  type PanelInteraction,
  showPanel,
} from "./common.js";
import { renderHubPanel, renderSettings } from "./hubViews.js";
import {
  handleEscalationRemove,
  handleEscalationSave,
  handleModuleAction,
  handleModuleModal,
} from "./moduleActions.js";
import { prefixModal } from "./moduleSettings.js";
import { PermitPanel } from "./PermitPanel.js";

export async function handleHubInteraction(
  interaction: PanelInteraction,
  services: BotServices,
): Promise<boolean> {
  if (!interaction.customId.startsWith("lumi:")) return false;

  const guildId = interaction.guildId;
  if (!guildId) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Server only",
          "The control panel only works in a server.",
        ),
      ),
    );
    return true;
  }

  if (interaction.customId.startsWith("lumi:addon:")) {
    await handleAddonInteraction(interaction, services);
    return true;
  }

  const allowed = await hasAdminAccess(
    {
      permits: services.permits,
      config: services.configService,
      observability: services.observability,
    },
    {
      guildId,
      userId: interaction.user.id,
      roleIds: roleIdsFrom(interaction.member, guildId),
      guildOwnerId: interaction.guild?.ownerId ?? null,
    },
    { memberPermissions: interaction.memberPermissions ?? null },
  );
  if (!allowed) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Missing permissions",
          "You need **Manage Server** or an admin permit to open the control panel.",
        ),
      ),
    );
    return true;
  }

  const ownerId = interaction.message?.interactionMetadata?.user.id;
  if (ownerId !== undefined && ownerId !== interaction.user.id) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Panel in use",
          "This panel belongs to another user. Run `/lumi` to open your own.",
        ),
      ),
    );
    return true;
  }

  if (interaction.isModalSubmit()) {
    await handleHubModal(interaction, services, guildId);
    return true;
  }

  const message = interaction.message;
  if (!message) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Panel expired",
          "Run `/lumi` again to open a new panel.",
        ),
      ),
    );
    return true;
  }

  const [, action, target, extra, extra2] = interaction.customId.split(":");

  switch (action) {
    case "home":
    case "modules":
    case "settings":
    case "permits":
    case "addons": {
      await showPanel(interaction, () =>
        renderHubPanel(action, interaction, services),
      );
      return true;
    }
    case "permitpanel": {
      const panel = new PermitPanel({
        permitRepo: services.permits,
        guildId,
        interaction,
        moduleLoader: services.moduleLoader,
        config: services.configService,
      });
      await panel.render();
      return true;
    }
    case "branding": {
      await handleBrandingAction(interaction, services, target ?? "open", extra);
      return true;
    }
    case "setprefix": {
      const policy = await getOwnerPolicy(services.db);
      if (!policy.allowCustomPrefix) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard(
              "Custom prefixes disabled",
              "The bot owner has disabled custom prefixes.",
            ),
          ),
        );
        return true;
      }
      await interaction.showModal(prefixModal());
      return true;
    }
    case "setreset": {
      await showPanel(interaction, async () => {
        await services.configService.reset(guildId, "prefix");
        return renderSettings(interaction, services);
      });
      return true;
    }
    case "toggleenforce": {
      await showPanel(interaction, async () => {
        await services.configService.update(
          guildId,
          "enforcePermits",
          (current) => current !== true,
        );
        return renderSettings(interaction, services);
      });
      return true;
    }
    default: {
      if (
        await handleModuleAction(interaction, services, {
          guildId,
          action,
          target,
          extra,
          extra2,
        })
      ) {
        return true;
      }
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Unknown action",
            "That button is out of date. Run `/lumi` again.",
          ),
        ),
      );
      return true;
    }
  }
}

const ModalHandlers: Record<
  string,
  (
    interaction: ModalSubmitInteraction,
    services: BotServices,
    guildId: string,
    parts: string[],
  ) => Promise<void>
> = {
  branding: async (interaction, services, _guildId, parts) => {
    if (parts[2] === "modal" && parts[3]) {
      await handleBrandingModal(interaction, services, parts[3]);
    }
  },
  setprefixmodal: async (interaction, services, guildId) => {
    const policy = await getOwnerPolicy(services.db);
    if (!policy.allowCustomPrefix) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Custom prefixes disabled",
            "The bot owner has disabled custom prefixes.",
          ),
        ),
      );
      return;
    }
    const prefix = interaction.fields.getTextInputValue("prefix").trim();
    if (!prefix || /\s/.test(prefix)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Invalid prefix",
            "A prefix cannot be empty or contain spaces. Enter one, or press Cancel.",
          ),
        ),
      );
      return;
    }
    await services.configService.set(guildId, "prefix", prefix);
    const card = await renderSettings(interaction, services);
    if (interaction.isFromMessage()) {
      await (interaction as MessageModalSubmit).update(card);
    } else {
      await interaction.reply(ephemeralCard(card));
    }
  },
  modinput: async (interaction, services, guildId, parts) => {
    const [, , moduleName, fieldKey, pageIndex] = parts;
    await handleModuleModal(
      interaction,
      services,
      guildId,
      moduleName,
      fieldKey,
      pageIndex,
    );
  },
  escsave: async (interaction, services, guildId, parts) => {
    const [, , moduleName, fieldKey, pageIndex, original] = parts;
    await handleEscalationSave(
      interaction,
      services,
      guildId,
      moduleName,
      fieldKey,
      pageIndex,
      original,
    );
  },
  escremove: async (interaction, services, guildId, parts) => {
    const [, , moduleName, fieldKey, pageIndex] = parts;
    await handleEscalationRemove(
      interaction,
      services,
      guildId,
      moduleName,
      fieldKey,
      pageIndex,
    );
  },
};

async function handleHubModal(
  interaction: ModalSubmitInteraction,
  services: BotServices,
  guildId: string,
): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[1];
  const handler = action ? ModalHandlers[action] : undefined;
  if (handler) {
    await handler(interaction, services, guildId, parts);
  }
}
