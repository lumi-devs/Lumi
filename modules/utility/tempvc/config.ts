import type { ModuleServices } from "@lumi/module-kit";
import {
  type TempVcConfig,
  TempVcConfigSchema,
  type TempVcGenerator,
} from "./panel.js";

export const TempVcModuleName = "tempvc";

export interface TempVcConfigWithGenerators {
  readonly config: TempVcConfig;
  readonly generatorsByChannelId: ReadonlyMap<string, TempVcGenerator>;
}

function buildConfigView(config: TempVcConfig): TempVcConfigWithGenerators {
  const generatorsByChannelId = new Map<string, TempVcGenerator>();
  for (const generator of config.generators) {
    generatorsByChannelId.set(generator.channelId, generator);
  }
  return { config, generatorsByChannelId };
}

/** Returns whether the tempvc module is enabled for the given guild. */
export const isModuleEnabled = (
  services: ModuleServices,
  guildId: string,
): boolean => services.modules.isEnabled(guildId, TempVcModuleName);

/**
 * Reads and validates the guild's tempvc configuration together with an O(1)
 * generator lookup map.
 */
export async function getTempVcConfigWithGenerators(
  services: ModuleServices,
  guildId: string,
): Promise<TempVcConfigWithGenerators> {
  let raw: unknown = {};
  try {
    raw =
      (await services.moduleConfig.read(
        guildId,
        TempVcModuleName,
      )) ?? {};
  } catch (error) {
    services.observability?.logger?.warn?.("tempvc config read failed", {
      guildId,
      error,
    });
    raw = {};
  }
  const source =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? { ...(raw as Record<string, unknown>) }
      : {};
  if (!Array.isArray(source.generators)) source.generators = [];
  let parsed: TempVcConfig;
  try {
    parsed = TempVcConfigSchema.parse(source);
  } catch (error) {
    services.observability?.logger?.warn?.(
      "tempvc config invalid, using defaults",
      { guildId, error },
    );
    parsed = TempVcConfigSchema.parse({});
  }
  return buildConfigView(parsed);
}

/** Reads and validates the guild's tempvc configuration. */
export async function getTempVcConfig(
  services: ModuleServices,
  guildId: string,
): Promise<TempVcConfig> {
  const entry = await getTempVcConfigWithGenerators(services, guildId);
  return entry.config;
}

/** Persists the guild's tempvc configuration. */
export async function saveTempVcConfig(
  services: ModuleServices,
  guildId: string,
  config: TempVcConfig,
): Promise<boolean> {
  if (typeof services.moduleConfig?.save !== "function") return false;
  try {
    await services.moduleConfig.save(guildId, TempVcModuleName, config);
    return true;
  } catch (error) {
    services.observability?.logger?.warn?.("tempvc config save failed", {
      guildId,
      error,
    });
    return false;
  }
}
