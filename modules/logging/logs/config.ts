import type { ModuleServices } from "@lumi/module-kit";
import { z } from "zod";

export const LoggingConfigSchema = z.object({
  messageLogChannel: z.string().nullable().optional(),
  editLogChannel: z.string().nullable().optional(),
  deleteLogChannel: z.string().nullable().optional(),
  voiceLogChannel: z.string().nullable().optional(),
  ignoredChannels: z.array(z.string()).default([]),
});

export type LoggingConfig = z.infer<typeof LoggingConfigSchema>;

export const LoggingConfigKey = "logs";

const ConfigCacheTtlMs = 15_000;
const ConfigCacheMaxEntries = 2_000;

interface ConfigCacheEntry {
  readonly value: LoggingConfig;
  readonly expiresAtMs: number;
}

const configCache = new Map<string, ConfigCacheEntry>();

function setCachedConfig(guildId: string, value: LoggingConfig): void {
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

/** Clears the in-memory L1 logging guild config cache. */
export function clearLoggingConfigCache(guildId?: string): void {
  if (guildId) {
    configCache.delete(guildId);
    return;
  }
  configCache.clear();
}

export const isLoggingEnabled = (
  services: ModuleServices,
  guildId: string,
): boolean => services.modules.isEnabled(guildId, "logs");

/**
 * Reads and validates the guild's logging configuration, using a short-lived L1
 * cache to avoid repeated config reads and Zod parsing on hot message/voice
 * listener paths.
 */
export async function getLoggingConfig(
  services: ModuleServices,
  guildId: string,
): Promise<LoggingConfig> {
  const cached = configCache.get(guildId);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }

  const stored = await services.moduleConfig.read(
    guildId,
    services.moduleName ?? LoggingConfigKey,
    LoggingConfigKey,
  );
  const parsed = LoggingConfigSchema.safeParse(stored ?? {});
  if (parsed.success) {
    setCachedConfig(guildId, parsed.data);
    return parsed.data;
  }

  services.observability?.logger?.warn?.(
    "[logging] invalid configuration, using defaults",
    { guildId, issues: parsed.error.issues },
  );
  const fallback = LoggingConfigSchema.parse({});
  setCachedConfig(guildId, fallback);
  return fallback;
}
