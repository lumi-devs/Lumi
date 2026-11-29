import type { ModuleServices } from "@lumi/module-kit";
import {
  type TempVcConfig,
  TempVcConfigSchema,
  type TempVcGenerator,
} from "./panel.js";

export const TempVcModuleName = "tempvc";

const ConfigCacheTtlMs = 15_000;
const ConfigCacheMaxEntries = 2_000;

export interface CachedTempVcConfig {
  readonly config: TempVcConfig;
  readonly generatorsByChannelId: ReadonlyMap<string, TempVcGenerator>;
}

interface ConfigCacheEntry {
  readonly value: CachedTempVcConfig;
  readonly expiresAtMs: number;
}

const configCache = new Map<string, ConfigCacheEntry>();

function buildCachedConfig(config: TempVcConfig): CachedTempVcConfig {
  const generatorsByChannelId = new Map<string, TempVcGenerator>();
  for (const generator of config.generators) {
    generatorsByChannelId.set(generator.channelId, generator);
  }
  return { config, generatorsByChannelId };
}

function setCachedConfig(guildId: string, value: CachedTempVcConfig): void {
  if (configCache.size >= ConfigCacheMaxEntries && !configCache.has(guildId)) {
    const oldest = configCache.keys().next().value;
    if (oldest !== undefined) configCache.delete(oldest);
  }
  configCache.delete(guildId);
  configCache.set(guildId, {
    value,
    expiresAtMs: Date.now() + ConfigCacheTtlMs,
  });
}

/** Clears the in-memory L1 tempvc guild config cache. */
export function clearConfigCache(guildId?: string): void {
  if (guildId) {
    configCache.delete(guildId);
    return;
  }
  configCache.clear();
}

/** Returns whether the tempvc module is enabled for the given guild. */
export const isModuleEnabled = (
  services: ModuleServices,
  guildId: string,
): boolean => services.modules.isEnabled(guildId, TempVcModuleName);

/**
 * Reads and validates the guild's tempvc configuration together with an O(1)
 * generator lookup map, using a short-lived L1 cache to avoid repeated Zod
 * parsing on hot voiceStateUpdate paths.
 */
export async function getTempVcConfigWithGenerators(
  services: ModuleServices,
  guildId: string,
): Promise<CachedTempVcConfig> {
  const cached = configCache.get(guildId);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }

  let raw: unknown = {};
  try {
    raw =
      (await services.moduleConfig.read(
        guildId,
        services.moduleName ?? TempVcModuleName,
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
  const entry = buildCachedConfig(parsed);
  setCachedConfig(guildId, entry);
  return entry;
}

/** Reads and validates the guild's tempvc configuration. */
export async function getTempVcConfig(
  services: ModuleServices,
  guildId: string,
): Promise<TempVcConfig> {
  const entry = await getTempVcConfigWithGenerators(services, guildId);
  return entry.config;
}

/** Persists the guild's tempvc configuration and refreshes the L1 cache. */
export async function saveTempVcConfig(
  services: ModuleServices,
  guildId: string,
  config: TempVcConfig,
): Promise<boolean> {
  if (typeof services.config.set !== "function") return false;
  try {
    await services.config.set(guildId, TempVcModuleName, config);
    setCachedConfig(guildId, buildCachedConfig(config));
    return true;
  } catch (error) {
    services.observability?.logger?.warn?.("tempvc config save failed", {
      guildId,
      error,
    });
    return false;
  }
}
