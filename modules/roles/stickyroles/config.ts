import type { ModuleServices } from "@lumi/module-kit";
import { z } from "zod";

export const StickyRolesModuleName = "stickyroles";
export const StickyRolesConfigKey = "stickyroles";
export const StickySnapshotKey = "snapshot";
export const MaxStickyRoles = 50;
export const DefaultSnapshotTtlDays = 30;

export const StickyRolesConfigSchema = z.object({
  restoreOnRejoin: z.boolean().default(true),
  snapshotTtlDays: z.number().int().min(1).max(365).default(DefaultSnapshotTtlDays),
  excludedRoleIds: z.array(z.string()).default([]),
  muteRoleId: z.string().nullable().default(null),
  restoreMutedRole: z.boolean().default(false),
  logChannelId: z.string().nullable().default(null),
  logRestores: z.boolean().default(true),
});

export type StickyRolesConfig = z.infer<typeof StickyRolesConfigSchema>;

/**
 * Reads sticky-role settings for a guild. Missing settings resolve to schema
 * defaults; malformed settings are reported and return `null` so callers never
 * act on a guessed configuration.
 */
export async function getStickyRolesConfig(
  services: ModuleServices,
  guildId: string,
): Promise<StickyRolesConfig | null> {
  const stored = await services.moduleConfig.read(guildId, StickyRolesConfigKey);
  if (stored === null || stored === undefined) {
    return StickyRolesConfigSchema.parse({});
  }

  const parsed = StickyRolesConfigSchema.safeParse(stored);
  if (parsed.success) return parsed.data;

  services.observability?.logger?.error?.(
    "[stickyroles] invalid configuration; snapshot and restore are paused",
    { guildId, issues: parsed.error.issues },
  );
  return null;
}

export function snapshotTtlMs(config: StickyRolesConfig): number {
  return config.snapshotTtlDays * 24 * 60 * 60 * 1000;
}
