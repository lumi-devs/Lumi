import type { ModuleServices } from "@lumi/module-kit";
import { z } from "zod";
import { readConfig } from "../../shared/roles.js";
export const VoiceRolesModuleName = "voiceroles";
export const VoiceRolesConfigKey = "voiceroles";
export const VoiceRolesConfigSchema = z.object({
  enabled: z.boolean().default(true),
  defaultGraceSeconds: z.number().int().min(0).max(86400).default(0),
});

export type VoiceRolesConfig = z.infer<typeof VoiceRolesConfigSchema>;

const ConfigCacheTtlMs = 15_000;
const ConfigCacheMaxEntries = 2_000;

interface ConfigCacheEntry {
  readonly value: VoiceRolesConfig;
  readonly expiresAtMs: number;
}

const configCache = new Map<string, ConfigCacheEntry>();

function setCachedConfig(guildId: string, value: VoiceRolesConfig): void {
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

/** Clears the in-memory L1 voiceroles guild config cache. */
export function clearConfigCache(guildId?: string): void {
  if (guildId) {
    configCache.delete(guildId);
    return;
  }
  configCache.clear();
}

/**
 * Reads and validates the guild's voiceroles configuration, using a 15s L1 TTL
 * cache to avoid repeated config reads and Zod parsing on hot voiceStateUpdate paths.
 */
export async function getVoiceRolesConfig(
  services: ModuleServices,
  guildId: string,
): Promise<VoiceRolesConfig> {
  const cached = configCache.get(guildId);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }
  const config = await readConfig(
    services,
    guildId,
    VoiceRolesConfigKey,
    VoiceRolesConfigSchema,
    VoiceRolesModuleName,
  );
  setCachedConfig(guildId, config);
  return config;
}
