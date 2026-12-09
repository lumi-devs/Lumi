import { type ModuleServices, TTL } from "@lumi/module-kit";
import { z } from "zod";
import { SnipeMaxPerChannel, SnipeTtlMs } from "./store.js";

export const SnipeConfigKey = "snipe";

const MaxAgeMinutes = SnipeTtlMs / 60_000;

export const SnipeConfigSchema = z.object({
  maxAgeMinutes: z.number().int().min(1).max(MaxAgeMinutes).default(MaxAgeMinutes),
  maxPerChannel: z
    .number()
    .int()
    .min(1)
    .max(SnipeMaxPerChannel)
    .default(SnipeMaxPerChannel),
  allowModeratorsOnly: z.boolean().default(true),
  logChannelId: z.string().nullable().default(null),
});

export type SnipeConfig = z.infer<typeof SnipeConfigSchema>;

export type SnipeConfigResult =
  | { readonly ok: true; readonly config: SnipeConfig }
  | { readonly ok: false; readonly reason: "invalid" | "read-failed" };

interface ConfigCacheEntry {
  readonly result: SnipeConfigResult;
  readonly expiresAtMs: number;
}

const ConfigCacheMaxEntries = 2_000;
const configCache = new Map<string, ConfigCacheEntry>();

export function clearSnipeConfigCache(): void {
  configCache.clear();
}

function cacheConfig(guildId: string, result: SnipeConfigResult): void {
  if (
    configCache.size >= ConfigCacheMaxEntries &&
    !configCache.has(guildId)
  ) {
    const oldest = configCache.keys().next().value;
    if (oldest !== undefined) configCache.delete(oldest);
  }
  configCache.delete(guildId);
  configCache.set(guildId, {
    result,
    expiresAtMs: Date.now() + TTL.moduleConfig,
  });
}

/**
 * Reads the guild's snipe configuration. A read failure or an invalid stored
 * shape disables the feature for that guild instead of falling back to
 * defaults.
 */
export async function readSnipeConfig(
  services: ModuleServices,
  guildId: string,
): Promise<SnipeConfigResult> {
  const cached = configCache.get(guildId);
  if (cached) {
    if (cached.expiresAtMs > Date.now()) return cached.result;
    configCache.delete(guildId);
  }

  let stored: unknown;
  try {
    stored = await services.moduleConfig.read(guildId, SnipeConfigKey);
  } catch (error) {
    services.observability?.logger?.warn?.(
      "[snipe] configuration read failed; feature disabled",
      { guildId, error },
    );
    const result: SnipeConfigResult = { ok: false, reason: "read-failed" };
    cacheConfig(guildId, result);
    return result;
  }

  const parsed = SnipeConfigSchema.safeParse(stored ?? {});
  if (parsed.success) {
    const result: SnipeConfigResult = { ok: true, config: parsed.data };
    cacheConfig(guildId, result);
    return result;
  }

  services.observability?.logger?.warn?.(
    "[snipe] invalid configuration; feature disabled for this guild",
    { guildId, issues: parsed.error.issues },
  );
  const result: SnipeConfigResult = { ok: false, reason: "invalid" };
  cacheConfig(guildId, result);
  return result;
}
