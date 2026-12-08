import { asIdList, isSnowflake } from "@lumi/module-kit";
import { z } from "zod";
import { ModerationConfigKey } from "./constants.js";

export type WarnAction = "timeout" | "kick" | "ban" | "quarantine";

export interface WarnThreshold {
  action: WarnAction;
  duration: number | null;
}

export interface ModerationConfig {
  quarantineRoleId: string | null;
  maxTargets: number;
  immuneRoleIds: string[];
  warnThresholds: Record<string, WarnThreshold>;
}

const ModerationDefaults: ModerationConfig = {
  quarantineRoleId: null,
  maxTargets: 10,
  immuneRoleIds: [],
  warnThresholds: {},
};

const SnowflakeSchema = z.string().regex(/^\d{16,22}$/);

export const ModerationConfigSchema = z.object({
  quarantineRoleId: SnowflakeSchema.nullable().default(null),
  maxTargets: z.number().int().min(1).max(100).default(10),
  immuneRoleIds: z.array(SnowflakeSchema).max(100).default([]),
  warnThresholds: z
    .record(
      z.string(),
      z.object({
        action: z.enum(["timeout", "kick", "ban", "quarantine"]),
        duration: z
          .number()
          .int()
          .min(60)
          .max(2_419_200)
          .nullable()
          .default(null),
      }),
    )
    .default({}),
});

function asThresholds(value: unknown): Record<string, WarnThreshold> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }

  const thresholds: Record<string, WarnThreshold> = {};
  for (const [key, entry] of Object.entries(value)) {
    const count = Number.parseInt(key, 10);
    if (!Number.isInteger(count) || count < 1) continue;
    if (typeof entry !== "object" || entry === null) continue;

    const { action, duration } = entry as {
      action?: unknown;
      duration?: unknown;
    };
    if (
      action !== "timeout" &&
      action !== "kick" &&
      action !== "ban" &&
      action !== "quarantine"
    ) {
      continue;
    }
    const seconds =
      typeof duration === "number" && Number.isFinite(duration)
        ? Math.min(2_419_200, Math.max(60, Math.floor(duration)))
        : null;

    thresholds[String(count)] = {
      action,
      duration: action === "timeout" ? (seconds ?? 60) : null,
    };
  }
  return thresholds;
}

interface ConfigServices {
  moduleConfig: {
    read(guildId: string, moduleName: string, key?: string): Promise<unknown>;
  };
  moduleName?: string;
}

export async function getModerationConfig(
  services: ConfigServices,
  guildId: string,
): Promise<ModerationConfig> {
  const stored = ((await services.moduleConfig.read(
    guildId,
    services.moduleName ?? ModerationConfigKey,
    ModerationConfigKey,
  )) ?? {}) as Record<string, unknown>;
  const quarantineRoleId = stored.quarantineRoleId;
  const maxTargets = stored.maxTargets;

  return {
    quarantineRoleId: isSnowflake(quarantineRoleId) ? quarantineRoleId : null,
    maxTargets:
      typeof maxTargets === "number" && Number.isFinite(maxTargets)
        ? Math.min(100, Math.max(1, Math.floor(maxTargets)))
        : ModerationDefaults.maxTargets,
    immuneRoleIds: asIdList(stored.immuneRoleIds, { unique: true }),
    warnThresholds: asThresholds(stored.warnThresholds),
  };
}
