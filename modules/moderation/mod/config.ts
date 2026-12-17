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
  appealsEnabled: boolean;
  appealChannelId: string | null;
  appealCooldownHours: number;
  reconcileEnabled: boolean;
  reconcileWindowMinutes: number;
}

const ModerationDefaults: ModerationConfig = {
  quarantineRoleId: null,
  maxTargets: 10,
  immuneRoleIds: [],
  warnThresholds: {},
  appealsEnabled: true,
  appealChannelId: null,
  appealCooldownHours: 24,
  reconcileEnabled: false,
  reconcileWindowMinutes: 60,
};

const SnowflakeSchema = z
  .string()
  .refine(isSnowflake, "Expected a Discord snowflake ID.");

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
  appealsEnabled: z.boolean().default(true),
  appealChannelId: SnowflakeSchema.nullable().default(null),
  appealCooldownHours: z.number().int().min(0).max(720).default(24),
  reconcileEnabled: z.boolean().default(false),
  reconcileWindowMinutes: z.number().int().min(5).max(1440).default(60),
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
  let raw: unknown = null;
  try {
    raw = await services.moduleConfig.read(guildId, ModerationConfigKey);
  } catch {
    raw = null;
  }
  const parsed = ModerationConfigSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const stored =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    return {
      quarantineRoleId: isSnowflake(stored.quarantineRoleId)
        ? stored.quarantineRoleId
        : null,
      maxTargets: clampInteger(
        stored.maxTargets,
        1,
        100,
        ModerationDefaults.maxTargets,
      ),
      immuneRoleIds: asIdList(stored.immuneRoleIds, { unique: true }),
      warnThresholds: asThresholds(stored.warnThresholds),
      appealsEnabled:
        typeof stored.appealsEnabled === "boolean"
          ? stored.appealsEnabled
          : ModerationDefaults.appealsEnabled,
      appealChannelId: isSnowflake(stored.appealChannelId)
        ? stored.appealChannelId
        : null,
      appealCooldownHours: clampInteger(
        stored.appealCooldownHours,
        0,
        720,
        ModerationDefaults.appealCooldownHours,
      ),
      reconcileEnabled:
        typeof stored.reconcileEnabled === "boolean"
          ? stored.reconcileEnabled
          : ModerationDefaults.reconcileEnabled,
      reconcileWindowMinutes: clampInteger(
        stored.reconcileWindowMinutes,
        5,
        1440,
        ModerationDefaults.reconcileWindowMinutes,
      ),
    };
  }

  return {
    quarantineRoleId: parsed.data.quarantineRoleId,
    maxTargets: parsed.data.maxTargets,
    immuneRoleIds: asIdList(parsed.data.immuneRoleIds, { unique: true }),
    warnThresholds: asThresholds(parsed.data.warnThresholds),
    appealsEnabled: parsed.data.appealsEnabled,
    appealChannelId: parsed.data.appealChannelId,
    appealCooldownHours: parsed.data.appealCooldownHours,
    reconcileEnabled: parsed.data.reconcileEnabled,
    reconcileWindowMinutes: parsed.data.reconcileWindowMinutes,
  };
}

function clampInteger(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
