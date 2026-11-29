import { error, fail } from "@sveltejs/kit";
import { z } from "zod";
import { recordAudit } from "#lib/server/audit.js";
import { requireGuildForm, requireGuildId } from "#lib/server/auth.js";
import {
  type DiscordChannel,
  fetchGuildChannels,
  VoiceChannelTypes,
} from "#lib/server/discord.js";
import { verifyGuildTargets } from "#lib/server/guildTargets.js";
import {
  configFor,
  displayValues,
  enabledConfigField,
  parseConfigForm,
} from "#lib/server/moduleConfig.js";
import {
  type CatalogModule,
  type ConfigField,
  invalidateModuleCatalog,
  moduleCatalog,
  setGuildModuleEnabled,
} from "#lib/server/modules.js";
import {
  deleteGuildSetting,
  readGuildSettings,
  setGuildSetting,
  updateGuildSetting,
} from "#lib/server/settings.js";
import { formString, IdSchema } from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

const TempVcModuleName = "tempvc";

class GeneratorActionError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function combineWarnings(
  ...warnings: Array<string | undefined>
): string | undefined {
  const parts = warnings.filter((w): w is string => Boolean(w));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

const TempVcGeneratorSchema = z.object({
  channelId: IdSchema,
  templateName: z.string().min(1).max(100).optional(),
  userLimit: z.number().int().min(0).max(99).optional(),
});

const AddGeneratorSchema = z.object({
  channelId: IdSchema,
  templateName: z.string().trim().max(100).optional(),
  userLimit: z
    .union([z.literal(""), z.coerce.number().int().min(0).max(99)])
    .optional(),
});

type TempVcGenerator = z.infer<typeof TempVcGeneratorSchema>;

function editableFields(module: CatalogModule) {
  return module.name === TempVcModuleName
    ? module.configFields.filter((field) => field.key !== "generators")
    : module.configFields;
}

function targetIds(
  fields: ConfigField[],
  values: Record<string, unknown>,
  previous: Record<string, unknown>,
) {
  const channels: string[] = [];
  const roles: string[] = [];
  const channelTypes: Array<{ id: string; types: readonly number[] }> = [];
  for (const field of fields) {
    const value = values[field.key];
    if (JSON.stringify(value) === JSON.stringify(previous[field.key])) {
      continue;
    }
    const types = field.channelTypes ?? [];
    if (field.type === "channel" && typeof value === "string") {
      channels.push(value);
      if (types.length > 0) channelTypes.push({ id: value, types });
    } else if (field.type === "role" && typeof value === "string") {
      roles.push(value);
    } else if (field.type === "multi-channel" && Array.isArray(value)) {
      const ids = value.filter((id): id is string => typeof id === "string");
      channels.push(...ids);
      if (types.length > 0) {
        channelTypes.push(...ids.map((id) => ({ id, types })));
      }
    } else if (field.type === "multi-role" && Array.isArray(value)) {
      roles.push(...value.filter((id): id is string => typeof id === "string"));
    }
  }
  return { channels, roles, channelTypes };
}

function parseGenerators(value: unknown): TempVcGenerator[] {
  if (!Array.isArray(value)) return [];
  const generators: TempVcGenerator[] = [];
  for (const entry of value) {
    const parsed = TempVcGeneratorSchema.safeParse(entry);
    if (parsed.success) generators.push(parsed.data);
  }
  return generators;
}

function voiceChannels(channels: DiscordChannel[]): DiscordChannel[] {
  return channels
    .filter((channel) =>
      (VoiceChannelTypes as readonly number[]).includes(channel.type),
    )
    .sort(
      (a, b) =>
        (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name),
    );
}

async function readModuleConfig(
  guildId: string,
  module: CatalogModule,
): Promise<Record<string, unknown>> {
  const settings = await readGuildSettings(guildId);
  return configFor(settings, module.configKey);
}

async function requireModule(
  guildId: string,
  name: string,
): Promise<CatalogModule> {
  const catalog = await moduleCatalog(guildId);
  if (!catalog) {
    throw error(
      503,
      "The bot is offline; module configuration is unavailable.",
    );
  }
  const module = catalog.find((entry) => entry.name === name);
  if (!module) throw error(404, "Module not found.");
  return module;
}

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const module = await requireModule(guildId, event.params.module ?? "");

  const settings = await readGuildSettings(guildId);
  const config = configFor(settings, module.configKey);
  const fields = editableFields(module);
  const isTempVc = module.name === TempVcModuleName;

  let generators: Array<TempVcGenerator & { name: string | null }> = [];
  let channels: DiscordChannel[] = [];
  let channelsError = false;
  if (isTempVc) {
    try {
      channels = voiceChannels(await fetchGuildChannels(guildId));
    } catch {
      channelsError = true;
    }
    const names = new Map(
      channels.map((channel) => [channel.id, channel.name]),
    );
    generators = parseGenerators(config.generators).map((generator) => ({
      ...generator,
      name: names.get(generator.channelId) ?? null,
    }));
  }

  return {
    module: { ...module, configFields: fields },
    config: displayValues(fields, config),
    tempvc: isTempVc ? { generators, channels, channelsError } : null,
  };
};

export const actions: Actions = {
  save: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const module = await requireModule(guildId, event.params.module ?? "");

    const fields = editableFields(module);
    const parsed = parseConfigForm(fields, data);
    if (!parsed.ok || !parsed.values) {
      return fail(400, { error: parsed.message ?? "Invalid configuration." });
    }

    const current = await readModuleConfig(guildId, module);
    if (module.name === TempVcModuleName) {
      parsed.values.generators = parseGenerators(current.generators);
    }

    const previous = displayValues(fields, current);
    const targets = await verifyGuildTargets(
      guildId,
      targetIds(fields, parsed.values, previous),
    );
    let targetWarning: string | undefined;
    if (!targets.ok) {
      if (targets.status !== 502) {
        return fail(targets.status, { error: targets.message });
      }
      targetWarning = `${targets.message} Saved without verifying Discord targets.`;
    }

    const { warning: settingWarning } = await setGuildSetting(
      guildId,
      module.configKey,
      parsed.values,
    );
    let moduleWarning: string | undefined;
    const enabledField = enabledConfigField(fields);
    if (enabledField) {
      const enabled = parsed.values[enabledField.key] === true;
      ({ warning: moduleWarning } = await setGuildModuleEnabled(
        guildId,
        module.name,
        enabled,
      ));
    } else {
      await invalidateModuleCatalog(guildId);
    }
    await recordAudit({
      guildId,
      userId,
      action: "dashboard.module.config",
      targetId: module.name,
      targetType: "module",
      changes: { configKey: module.configKey },
    });
    const warning = combineWarnings(
      targetWarning,
      settingWarning,
      moduleWarning,
    );
    return {
      success: `Saved ${module.displayName} configuration.`,
      ...(warning ? { warning } : {}),
    };
  },

  reset: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    const module = await requireModule(guildId, event.params.module ?? "");

    const { warning: settingWarning } = await deleteGuildSetting(
      guildId,
      module.configKey,
    );
    let moduleWarning: string | undefined;
    const enabledField = enabledConfigField(editableFields(module));
    if (enabledField) {
      const enabled = enabledField.default === true;
      ({ warning: moduleWarning } = await setGuildModuleEnabled(
        guildId,
        module.name,
        enabled,
      ));
    } else {
      await invalidateModuleCatalog(guildId);
    }
    await recordAudit({
      guildId,
      userId,
      action: "dashboard.module.config.reset",
      targetId: module.name,
      targetType: "module",
      changes: { configKey: module.configKey },
    });
    const warning = combineWarnings(settingWarning, moduleWarning);
    return {
      success: `Reset ${module.displayName} configuration.`,
      ...(warning ? { warning } : {}),
    };
  },

  toggle: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const module = await requireModule(guildId, event.params.module ?? "");
    const enabled = formString(data, "enabled") === "true";

    const { warning } = await setGuildModuleEnabled(
      guildId,
      module.name,
      enabled,
    );
    await recordAudit({
      guildId,
      userId,
      action: enabled ? "dashboard.module.enable" : "dashboard.module.disable",
      targetId: module.name,
      targetType: "module",
    });
    return {
      success: `${module.displayName} ${enabled ? "enabled" : "disabled"}.`,
      ...(warning ? { warning } : {}),
    };
  },

  addGenerator: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const module = await requireModule(guildId, event.params.module ?? "");
    if (module.name !== TempVcModuleName) {
      return fail(404, { error: "Module not found." });
    }

    const parsed = AddGeneratorSchema.safeParse({
      channelId: formString(data, "channelId"),
      templateName: formString(data, "templateName").trim() || undefined,
      userLimit: formString(data, "userLimit").trim() || undefined,
    });
    if (!parsed.success) {
      return fail(400, {
        error: parsed.error.issues[0]?.message ?? "Invalid generator.",
      });
    }

    const channels = await fetchGuildChannels(guildId).catch(() => null);
    if (!channels) {
      return fail(502, { error: "Could not load the server channels." });
    }
    const channel = channels.find(
      (entry) =>
        entry.id === parsed.data.channelId &&
        (VoiceChannelTypes as readonly number[]).includes(entry.type),
    );
    if (!channel) {
      return fail(400, { error: "Choose an existing voice channel." });
    }

    const generator: TempVcGenerator = {
      channelId: channel.id,
      ...(parsed.data.templateName
        ? { templateName: parsed.data.templateName }
        : {}),
      ...(typeof parsed.data.userLimit === "number"
        ? { userLimit: parsed.data.userLimit }
        : {}),
    };

    let warning: string | undefined;
    try {
      ({ warning } = await updateGuildSetting(
        guildId,
        module.configKey,
        (raw) => {
          const current =
            raw && typeof raw === "object" && !Array.isArray(raw)
              ? (raw as Record<string, unknown>)
              : {};
          const generators = parseGenerators(current.generators);
          if (generators.some((entry) => entry.channelId === channel.id)) {
            throw new GeneratorActionError(
              400,
              "That channel is already a generator.",
            );
          }
          if (generators.length >= 50) {
            throw new GeneratorActionError(
              400,
              "A guild can have at most 50 generators.",
            );
          }
          return {
            ...current,
            generators: [...generators, generator],
          };
        },
      ));
    } catch (err) {
      if (err instanceof GeneratorActionError) {
        return fail(err.status, { error: err.message });
      }
      throw err;
    }

    await recordAudit({
      guildId,
      userId,
      action: "dashboard.module.tempvc.generator.add",
      targetId: channel.id,
      targetType: "channel",
      changes: { generator },
    });
    return {
      success: `Added #${channel.name} as a generator.`,
      ...(warning ? { warning } : {}),
    };
  },

  removeGenerator: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const module = await requireModule(guildId, event.params.module ?? "");
    if (module.name !== TempVcModuleName) {
      return fail(404, { error: "Module not found." });
    }

    const channelId = formString(data, "channelId").trim();
    if (!IdSchema.safeParse(channelId).success) {
      return fail(400, { error: "Invalid generator channel." });
    }

    let warning: string | undefined;
    try {
      ({ warning } = await updateGuildSetting(
        guildId,
        module.configKey,
        (raw) => {
          const current =
            raw && typeof raw === "object" && !Array.isArray(raw)
              ? (raw as Record<string, unknown>)
              : {};
          const generators = parseGenerators(current.generators);
          const next = generators.filter(
            (entry) => entry.channelId !== channelId,
          );
          if (next.length === generators.length) {
            throw new GeneratorActionError(
              404,
              "That generator was already removed.",
            );
          }
          return {
            ...current,
            generators: next,
          };
        },
      ));
    } catch (err) {
      if (err instanceof GeneratorActionError) {
        return fail(err.status, { error: err.message });
      }
      throw err;
    }

    await recordAudit({
      guildId,
      userId,
      action: "dashboard.module.tempvc.generator.remove",
      targetId: channelId,
      targetType: "channel",
    });
    return {
      success: "Generator removed.",
      ...(warning ? { warning } : {}),
    };
  },
};
