import type { ModuleServices } from "@lumi/module-kit";
import { isSnowflake, withKeyLock } from "@lumi/module-kit";
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";
import type { MessageComponentInteraction } from "discord.js";
import { replyError } from "../../shared/replies.js";
import { getTempVcConfig, saveTempVcConfig } from "./config.js";
import { stripPrefix, TempVcIds, TempVcPrefixes } from "./ids.js";
import { showTextModal } from "./modals.js";
import {
  type TempVcConfig,
  TempVcConfigSchema,
  type TempVcGenerator,
} from "./panel.js";
import { showCard } from "./reply.js";
import type { TempVcInteraction } from "./types.js";
import {
  adminPanelCard,
  configPanelCard,
  generatorManageCard,
  generatorRemoveCard,
} from "./ui-admin.js";

async function showAdminPanel(
  interaction: TempVcInteraction,
  services: ModuleServices,
  notice?: string,
): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) return;
  const config = await getTempVcConfig(services, guildId);
  await showCard(
    interaction,
    adminPanelCard(interaction.guild ?? null, config, notice),
  );
}

async function loadGenerator(
  interaction: TempVcInteraction,
  services: ModuleServices,
  generatorId: string,
): Promise<{ config: TempVcConfig; generator: TempVcGenerator } | null> {
  const guildId = interaction.guildId;
  if (!guildId) return null;
  const config = await getTempVcConfig(services, guildId);
  const generator = config.generators.find(
    (item) => item.channelId === generatorId,
  );
  if (!generator) {
    await replyError(
      interaction,
      "Generator missing",
      "That generator is no longer configured.",
    );
    return null;
  }
  return { config, generator };
}

async function showGeneratorPanel(
  interaction: TempVcInteraction,
  services: ModuleServices,
  generatorId: string,
  notice?: string,
): Promise<void> {
  const loaded = await loadGenerator(interaction, services, generatorId);
  if (!loaded) return;
  await showCard(
    interaction,
    generatorManageCard(
      interaction.guild ?? null,
      loaded.generator,
      loaded.config,
      notice,
    ),
  );
}

async function saveConfigOrReply(
  interaction: TempVcInteraction,
  services: ModuleServices,
  guildId: string,
  config: TempVcConfig,
  failure: string,
): Promise<boolean> {
  const saved = await saveTempVcConfig(services, guildId, config);
  if (!saved) await replyError(interaction, "Save failed", failure);
  return saved;
}

async function updateTempVcConfig(
  interaction: TempVcInteraction,
  services: ModuleServices,
  guildId: string,
  failure: string,
  updater: (
    config: TempVcConfig,
  ) => Promise<
    | { ok: true; next: TempVcConfig }
    | { ok: false; handled?: boolean }
  >,
): Promise<TempVcConfig | null> {
  return withKeyLock(
    services,
    `tempvc:config:${guildId}`,
    async () => {
      const config = await getTempVcConfig(services, guildId);
      const outcome = await updater(config);
      if (!outcome.ok) return null;
      const saved = await saveConfigOrReply(
        interaction,
        services,
        guildId,
        outcome.next,
        failure,
      );
      return saved ? outcome.next : null;
    },
  );
}

const configFieldMeta: Record<
  string,
  {
    title: string;
    label: string;
    maxLength: number;
    min?: number;
    max?: number;
    integer?: boolean;
  }
> = {
  templateName: {
    title: "Name template",
    label: "Channel name template ({user} = member)",
    maxLength: 100,
  },
  defaultUserLimit: {
    title: "Default user limit",
    label: "User limit (0 = unlimited)",
    maxLength: 2,
    min: 0,
    max: 99,
    integer: true,
  },
  defaultBitrate: {
    title: "Default bitrate",
    label: "Bitrate in bps (8000-384000)",
    maxLength: 6,
    min: 8000,
    max: 384000,
    integer: true,
  },
  maxChannels: {
    title: "Max channels",
    label: "Guild-wide channel limit",
    maxLength: 3,
    min: 1,
    max: 200,
    integer: true,
  },
  maxPerUser: {
    title: "Max per user",
    label: "Channels one member may own",
    maxLength: 2,
    min: 1,
    max: 10,
    integer: true,
  },
  emptyTimeoutMs: {
    title: "Empty timeout",
    label: "Milliseconds before empty deletion (0 = immediate)",
    maxLength: 9,
    min: 0,
    max: 604800000,
    integer: true,
  },
  createCooldownMs: {
    title: "Create cooldown",
    label: "Milliseconds between creations (0 = off)",
    maxLength: 6,
    min: 0,
    max: 300000,
    integer: true,
  },
};

async function openConfigModal(
  interaction: MessageComponentInteraction,
  key: string,
  config: TempVcConfig,
): Promise<void> {
  const meta = configFieldMeta[key];
  if (!meta) {
    await replyError(
      interaction,
      "Unknown setting",
      "That setting cannot be edited.",
    );
    return;
  }
  const current = (config as Record<string, unknown>)[key];
  await showTextModal(interaction, {
    customId: TempVcIds.cfgModal(key),
    title: meta.title,
    label: meta.label,
    maxLength: meta.maxLength,
    value: String(current ?? ""),
  });
}

async function generatorModal(
  interaction: MessageComponentInteraction,
  config: TempVcConfig,
  generatorId: string,
  kind: "rename" | "limit",
): Promise<void> {
  const generator = config.generators.find(
    (item) => item.channelId === generatorId,
  );
  if (!generator) {
    await replyError(
      interaction,
      "Generator missing",
      "That generator is no longer configured.",
    );
    return;
  }
  const rename = kind === "rename";
  await showTextModal(interaction, {
    customId: rename
      ? TempVcIds.adminModalRename(generator.channelId)
      : TempVcIds.adminModalLimit(generator.channelId),
    title: rename ? "Rename Generator Template" : "Set Generator User Limit",
    label: rename
      ? "Channel name template ({user} = member)"
      : "User limit (0 = unlimited)",
    maxLength: rename ? 100 : 2,
    value: rename
      ? (generator.templateName ?? config.templateName)
      : String(generator.userLimit ?? config.defaultUserLimit),
  });
}

export async function handleAdminInteraction(
  interaction: TempVcInteraction,
  services: ModuleServices,
  customId: string,
): Promise<void> {
  if (
    !(await hasPermitAccess(
      services,
      permitActorFromInteraction(interaction),
      "tempvc.admin",
      { memberPermissions: interaction.memberPermissions ?? null },
    ))
  ) {
    await replyError(
      interaction,
      "Staff only",
      "You need the **tempvc.admin** permit or **Manage Server** to use generator management.",
    );
    return;
  }

  const guildId = interaction.guildId;
  if (!guildId) return;

  if (customId === TempVcIds.adminAdd) {
    const channelId = interaction.values?.[0];
    if (!isSnowflake(channelId)) {
      await replyError(
        interaction,
        "Invalid channel",
        "Choose a voice channel.",
      );
      return;
    }
    let alreadyConfigured = false;
    const saved = await updateTempVcConfig(
      interaction,
      services,
      guildId,
      "Could not save the generator.",
      async (config) => {
        if (config.generators.some((item) => item.channelId === channelId)) {
          alreadyConfigured = true;
          return { ok: false };
        }
        return {
          ok: true,
          next: {
            ...config,
            generators: [
              ...config.generators,
              {
                channelId,
                templateName: config.templateName,
                userLimit: config.defaultUserLimit,
              },
            ],
          },
        };
      },
    );
    if (alreadyConfigured) {
      await showAdminPanel(
        interaction,
        services,
        "That channel is already a generator.",
      );
      return;
    }
    if (!saved) return;
    await showAdminPanel(
      interaction,
      services,
      `Added <#${channelId}> as a generator.`,
    );
    return;
  }

  if (customId === TempVcIds.adminPick) {
    const generatorId = interaction.values?.[0];
    if (!isSnowflake(generatorId)) {
      await replyError(interaction, "Invalid generator", "Choose a generator.");
      return;
    }
    await showGeneratorPanel(interaction, services, generatorId);
    return;
  }

  if (customId === TempVcIds.adminBack) {
    await showAdminPanel(interaction, services);
    return;
  }

  if (customId === TempVcIds.adminConfig) {
    const config = await getTempVcConfig(services, guildId);
    await showCard(interaction, configPanelCard(config));
    return;
  }

  const adminRename = stripPrefix(customId, TempVcPrefixes.adminModalRename);
  if (adminRename) {
    if (!isSnowflake(adminRename)) {
      await replyError(interaction, "Invalid generator", "Choose a generator.");
      return;
    }
    const value = String(
      interaction.fields?.getTextInputValue("value") ?? "",
    ).trim();
    if (value.length === 0) {
      await replyError(
        interaction,
        "Invalid template",
        "The template cannot be empty.",
      );
      return;
    }
    const templateName = value.slice(0, 100);
    const saved = await updateTempVcConfig(
      interaction,
      services,
      guildId,
      "Could not save the template.",
      async (config) => {
        if (!config.generators.some((item) => item.channelId === adminRename)) {
          await replyError(
            interaction,
            "Generator missing",
            "That generator is no longer configured.",
          );
          return { ok: false };
        }
        return {
          ok: true,
          next: {
            ...config,
            generators: config.generators.map((item) =>
              item.channelId === adminRename
                ? { ...item, templateName }
                : item,
            ),
          },
        };
      },
    );
    if (!saved) return;
    await showGeneratorPanel(
      interaction,
      services,
      adminRename,
      "Template updated.",
    );
    return;
  }

  const adminLimit = stripPrefix(customId, TempVcPrefixes.adminModalLimit);
  if (adminLimit) {
    if (!isSnowflake(adminLimit)) {
      await replyError(interaction, "Invalid generator", "Choose a generator.");
      return;
    }
    const raw = String(
      interaction.fields?.getTextInputValue("value") ?? "",
    ).trim();
    const limit = Number.parseInt(raw, 10);
    if (!Number.isInteger(limit) || limit < 0 || limit > 99) {
      await replyError(
        interaction,
        "Invalid limit",
        "Enter a number from 0 to 99.",
      );
      return;
    }
    const saved = await updateTempVcConfig(
      interaction,
      services,
      guildId,
      "Could not save the limit.",
      async (config) => {
        if (!config.generators.some((item) => item.channelId === adminLimit)) {
          await replyError(
            interaction,
            "Generator missing",
            "That generator is no longer configured.",
          );
          return { ok: false };
        }
        return {
          ok: true,
          next: {
            ...config,
            generators: config.generators.map((item) =>
              item.channelId === adminLimit
                ? { ...item, userLimit: limit }
                : item,
            ),
          },
        };
      },
    );
    if (!saved) return;
    await showGeneratorPanel(
      interaction,
      services,
      adminLimit,
      `Limit set to ${limit === 0 ? "unlimited" : limit}.`,
    );
    return;
  }

  const adminRemoveConfirm = stripPrefix(
    customId,
    TempVcPrefixes.adminRemoveConfirm,
  );
  if (adminRemoveConfirm) {
    if (!isSnowflake(adminRemoveConfirm)) {
      await replyError(interaction, "Invalid generator", "Choose a generator.");
      return;
    }
    const saved = await updateTempVcConfig(
      interaction,
      services,
      guildId,
      "Could not remove the generator.",
      async (config) => {
        const filtered = config.generators.filter(
          (item) => item.channelId !== adminRemoveConfirm,
        );
        if (filtered.length === config.generators.length) {
          await replyError(
            interaction,
            "Generator missing",
            "That generator is no longer configured.",
          );
          return { ok: false };
        }
        return {
          ok: true,
          next: { ...config, generators: filtered },
        };
      },
    );
    if (!saved) return;
    await showAdminPanel(
      interaction,
      services,
      `Removed <#${adminRemoveConfirm}> as a generator.`,
    );
    return;
  }

  const adminRemoveCancel = stripPrefix(
    customId,
    TempVcPrefixes.adminRemoveCancel,
  );
  if (adminRemoveCancel) {
    if (!isSnowflake(adminRemoveCancel)) {
      await replyError(interaction, "Invalid generator", "Choose a generator.");
      return;
    }
    await showGeneratorPanel(interaction, services, adminRemoveCancel);
    return;
  }

  const adminRemove = stripPrefix(customId, TempVcPrefixes.adminRemove);
  if (adminRemove) {
    if (!isSnowflake(adminRemove)) {
      await replyError(interaction, "Invalid generator", "Choose a generator.");
      return;
    }
    const loaded = await loadGenerator(interaction, services, adminRemove);
    if (!loaded) return;
    await showCard(
      interaction,
      generatorRemoveCard(interaction.guild ?? null, loaded.generator),
    );
    return;
  }

  const adminRenameButton = stripPrefix(customId, TempVcPrefixes.adminRename);
  if (adminRenameButton) {
    if (!isSnowflake(adminRenameButton)) {
      await replyError(interaction, "Invalid generator", "Choose a generator.");
      return;
    }
    if (!interaction.isMessageComponent()) return;
    const config = await getTempVcConfig(services, guildId);
    await generatorModal(interaction, config, adminRenameButton, "rename");
    return;
  }

  const adminLimitButton = stripPrefix(customId, TempVcPrefixes.adminLimit);
  if (adminLimitButton) {
    if (!isSnowflake(adminLimitButton)) {
      await replyError(interaction, "Invalid generator", "Choose a generator.");
      return;
    }
    if (!interaction.isMessageComponent()) return;
    const config = await getTempVcConfig(services, guildId);
    await generatorModal(interaction, config, adminLimitButton, "limit");
    return;
  }

  if (customId === TempVcIds.cfgCategory) {
    const channelId = interaction.values?.[0];
    if (!isSnowflake(channelId)) {
      await replyError(interaction, "Invalid category", "Choose a category.");
      return;
    }
    const next = await updateTempVcConfig(
      interaction,
      services,
      guildId,
      "Could not save the category.",
      async (config) => ({ ok: true, next: { ...config, categoryId: channelId } }),
    );
    if (!next) return;
    await showCard(
      interaction,
      configPanelCard(next, `Category set to <#${channelId}>.`),
    );
    return;
  }

  if (customId === TempVcIds.cfgEdit) {
    const key = interaction.values?.[0];
    if (typeof key !== "string") {
      await replyError(interaction, "Invalid setting", "Choose a setting.");
      return;
    }
    const config = await getTempVcConfig(services, guildId);
    if (!interaction.isMessageComponent()) return;
    await openConfigModal(interaction, key, config);
    return;
  }

  const cfgModal = stripPrefix(customId, TempVcPrefixes.cfgModal);
  if (cfgModal) {
    const meta = configFieldMeta[cfgModal];
    if (!meta) {
      await replyError(
        interaction,
        "Unknown setting",
        "That setting cannot be edited.",
      );
      return;
    }
    const raw = String(
      interaction.fields?.getTextInputValue("value") ?? "",
    ).trim();
    let value: string | number;
    if (meta.integer) {
      const parsed = Number.parseInt(raw, 10);
      const min = meta.min ?? Number.MIN_SAFE_INTEGER;
      const max = meta.max ?? Number.MAX_SAFE_INTEGER;
      if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
        await replyError(
          interaction,
          "Invalid value",
          `Enter a whole number from ${min} to ${max}.`,
        );
        return;
      }
      value = parsed;
    } else {
      if (raw.length === 0) {
        await replyError(interaction, "Invalid value", "Enter a value.");
        return;
      }
      value = raw.slice(0, meta.maxLength);
    }
    const next = await updateTempVcConfig(
      interaction,
      services,
      guildId,
      "Could not save the setting.",
      async (config) => ({
        ok: true,
        next: TempVcConfigSchema.parse({
          ...config,
          [cfgModal]: value,
        }),
      }),
    );
    if (!next) return;
    await showCard(
      interaction,
      configPanelCard(next, `**${meta.title}** updated.`),
    );
    return;
  }

  await showAdminPanel(interaction, services);
}
