import { asIdList, isSnowflake, TTL } from "@lumi/module-kit";
import { z } from "zod";
import { LevelingConfigKey } from "./constants.js";
import {
  isLevelFormula,
  type LevelFormula,
  LevelFormulas,
} from "./formulas.js";

export interface LevelReward {
  level: number;
  roleId: string;
  removePrevious: boolean;
}

interface RoleMultiplier {
  roleId: string;
  multiplier: number;
}

interface ChannelMultiplier {
  channelId: string;
  multiplier: number;
}

export interface LevelingConfig {
  levelFormula: LevelFormula;
  xpPerMessage: number;
  cooldownSeconds: number;
  voiceEnabled: boolean;
  voiceXpPerMinute: number;
  announceEnabled: boolean;
  announceChannel: string | null;
  announceMessage: string;
  minMessageLength: number;
  roleRewards: LevelReward[];
  roleStack: boolean;
  keepXpOnLeave: boolean;
  globalMultiplier: number;
  multiplierRoles: RoleMultiplier[];
  channelMultipliers: ChannelMultiplier[];
  ignoredChannels: string[];
  whitelistedChannels: string[];
  ignoredRoles: string[];
  whitelistedRoles: string[];
}

export const AnnounceMessageDefault = "{user} reached level {level}!";

const LevelingDefaults: LevelingConfig = {
  levelFormula: "disgaea",
  xpPerMessage: 15,
  cooldownSeconds: 60,
  voiceEnabled: false,
  voiceXpPerMinute: 4,
  announceEnabled: true,
  announceChannel: null,
  announceMessage: AnnounceMessageDefault,
  minMessageLength: 4,
  roleRewards: [],
  roleStack: true,
  keepXpOnLeave: true,
  globalMultiplier: 1,
  multiplierRoles: [],
  channelMultipliers: [],
  ignoredChannels: [],
  whitelistedChannels: [],
  ignoredRoles: [],
  whitelistedRoles: [],
};

const SnowflakeSchema = z.string().regex(/^\d{16,22}$/);

export const LevelingConfigSchema = z.object({
  levelFormula: z.enum(LevelFormulas).default("disgaea"),
  xpPerMessage: z.number().int().min(1).max(1000).default(15),
  cooldownSeconds: z.number().int().min(1).max(3600).default(60),
  voiceEnabled: z.boolean().default(false),
  voiceXpPerMinute: z.number().int().min(1).max(1000).default(4),
  announceEnabled: z.boolean().default(true),
  announceChannel: SnowflakeSchema.nullable().default(null),
  announceMessage: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .default(AnnounceMessageDefault),
  minMessageLength: z.number().int().min(0).max(500).default(4),
  roleRewards: z
    .array(
      z.object({
        level: z.number().int().min(1),
        roleId: SnowflakeSchema,
        removePrevious: z.boolean().default(false),
      }),
    )
    .max(100)
    .default([]),
  roleStack: z.boolean().default(true),
  keepXpOnLeave: z.boolean().default(true),
  globalMultiplier: z.number().min(0).max(100).default(1),
  multiplierRoles: z
    .array(
      z.object({
        roleId: SnowflakeSchema,
        multiplier: z.number().gt(0).max(100),
      }),
    )
    .max(100)
    .default([]),
  channelMultipliers: z
    .array(
      z.object({
        channelId: SnowflakeSchema,
        multiplier: z.number().gt(0).max(100),
      }),
    )
    .max(100)
    .default([]),
  ignoredChannels: z.array(SnowflakeSchema).max(100).default([]),
  whitelistedChannels: z.array(SnowflakeSchema).max(100).default([]),
  ignoredRoles: z.array(SnowflakeSchema).max(100).default([]),
  whitelistedRoles: z.array(SnowflakeSchema).max(100).default([]),
});

function asRewards(value: unknown): LevelReward[] {
  if (!Array.isArray(value)) return [];
  const rewards: LevelReward[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { level, roleId, removePrevious } = entry as {
      level?: unknown;
      roleId?: unknown;
      removePrevious?: unknown;
    };
    if (typeof level !== "number" || !Number.isInteger(level) || level < 1) {
      continue;
    }
    if (!isSnowflake(roleId)) continue;
    if (rewards.some((reward) => reward.level === level)) continue;
    rewards.push({
      level,
      roleId,
      removePrevious: removePrevious === true,
    });
  }
  return rewards.sort((a, b) => a.level - b.level);
}

function asRoleMultipliers(value: unknown): RoleMultiplier[] {
  if (!Array.isArray(value)) return [];
  const multipliers: RoleMultiplier[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { roleId, multiplier } = entry as {
      roleId?: unknown;
      multiplier?: unknown;
    };
    if (!isSnowflake(roleId) || !isMultiplier(multiplier)) continue;
    if (multipliers.some((existing) => existing.roleId === roleId)) continue;
    multipliers.push({ roleId, multiplier });
  }
  return multipliers;
}

function asChannelMultipliers(value: unknown): ChannelMultiplier[] {
  if (!Array.isArray(value)) return [];
  const multipliers: ChannelMultiplier[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { channelId, multiplier } = entry as {
      channelId?: unknown;
      multiplier?: unknown;
    };
    if (!isSnowflake(channelId) || !isMultiplier(multiplier)) continue;
    if (multipliers.some((existing) => existing.channelId === channelId)) {
      continue;
    }
    multipliers.push({ channelId, multiplier });
  }
  return multipliers;
}

function isMultiplier(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 100
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const ConfigCacheMaxEntries = 2_000;

interface ConfigCacheEntry {
  readonly value: LevelingConfig;
  readonly expiresAtMs: number;
}

const configCache = new Map<string, ConfigCacheEntry>();

function setCachedConfig(guildId: string, value: LevelingConfig): void {
  if (configCache.size >= ConfigCacheMaxEntries && !configCache.has(guildId)) {
    const oldest = configCache.keys().next().value;
    if (oldest !== undefined) configCache.delete(oldest);
  }
  configCache.delete(guildId);
  configCache.set(guildId, {
    value,
    expiresAtMs: Date.now() + TTL.moduleConfig,
  });
}

/** Clears the in-memory L1 leveling guild config cache. */
export function clearLevelingConfigCache(guildId?: string): void {
  if (guildId) {
    configCache.delete(guildId);
    return;
  }
  configCache.clear();
}

interface ConfigServices {
  moduleConfig: {
    read(guildId: string, moduleName: string, key?: string): Promise<unknown>;
  };
  moduleName?: string;
}

/**
 * Reads and normalizes the guild's leveling configuration, using a short-lived
 * L1 cache to avoid repeated config reads and parsing on hot message/voice paths.
 */
export async function getLevelingConfig(
  services: ConfigServices,
  guildId: string,
): Promise<LevelingConfig> {
  const cached = configCache.get(guildId);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.value;
  }

  const stored = ((await services.moduleConfig.read(
    guildId,
    services.moduleName ?? LevelingConfigKey,
    LevelingConfigKey,
  )) ?? {}) as Record<string, unknown>;

  const announceChannel = stored.announceChannel;
  const config: LevelingConfig = {
    levelFormula: isLevelFormula(stored.levelFormula)
      ? stored.levelFormula
      : LevelingDefaults.levelFormula,
    xpPerMessage: Math.floor(
      clamp(
        typeof stored.xpPerMessage === "number" &&
          Number.isFinite(stored.xpPerMessage)
          ? stored.xpPerMessage
          : LevelingDefaults.xpPerMessage,
        1,
        1000,
      ),
    ),
    cooldownSeconds: Math.floor(
      clamp(
        typeof stored.cooldownSeconds === "number" &&
          Number.isFinite(stored.cooldownSeconds)
          ? stored.cooldownSeconds
          : LevelingDefaults.cooldownSeconds,
        1,
        3600,
      ),
    ),
    voiceEnabled:
      typeof stored.voiceEnabled === "boolean"
        ? stored.voiceEnabled
        : LevelingDefaults.voiceEnabled,
    voiceXpPerMinute: Math.floor(
      clamp(
        typeof stored.voiceXpPerMinute === "number" &&
          Number.isFinite(stored.voiceXpPerMinute)
          ? stored.voiceXpPerMinute
          : LevelingDefaults.voiceXpPerMinute,
        1,
        1000,
      ),
    ),
    announceEnabled:
      typeof stored.announceEnabled === "boolean"
        ? stored.announceEnabled
        : LevelingDefaults.announceEnabled,
    announceChannel: isSnowflake(announceChannel) ? announceChannel : null,
    announceMessage: (typeof stored.announceMessage === "string" &&
    stored.announceMessage.length > 0
      ? stored.announceMessage
      : LevelingDefaults.announceMessage
    ).slice(0, 500),
    minMessageLength: Math.floor(
      clamp(
        typeof stored.minMessageLength === "number" &&
          Number.isFinite(stored.minMessageLength)
          ? stored.minMessageLength
          : LevelingDefaults.minMessageLength,
        0,
        500,
      ),
    ),
    roleRewards: asRewards(stored.roleRewards),
    roleStack:
      typeof stored.roleStack === "boolean"
        ? stored.roleStack
        : LevelingDefaults.roleStack,
    keepXpOnLeave:
      typeof stored.keepXpOnLeave === "boolean"
        ? stored.keepXpOnLeave
        : LevelingDefaults.keepXpOnLeave,
    globalMultiplier: clamp(
      typeof stored.globalMultiplier === "number" &&
        Number.isFinite(stored.globalMultiplier)
        ? stored.globalMultiplier
        : LevelingDefaults.globalMultiplier,
      0,
      100,
    ),
    multiplierRoles: asRoleMultipliers(stored.multiplierRoles),
    channelMultipliers: asChannelMultipliers(stored.channelMultipliers),
    ignoredChannels: asIdList(stored.ignoredChannels),
    whitelistedChannels: asIdList(stored.whitelistedChannels),
    ignoredRoles: asIdList(stored.ignoredRoles),
    whitelistedRoles: asIdList(stored.whitelistedRoles),
  };
  setCachedConfig(guildId, config);
  return config;
}

export function channelEarnsXp(
  config: Pick<LevelingConfig, "ignoredChannels" | "whitelistedChannels">,
  channelId: string,
): boolean {
  if (config.whitelistedChannels.length > 0) {
    return config.whitelistedChannels.includes(channelId);
  }
  return !config.ignoredChannels.includes(channelId);
}

export function rolesEarnXp(
  config: Pick<LevelingConfig, "ignoredRoles" | "whitelistedRoles">,
  roleIds: Iterable<string>,
): boolean {
  const roles = new Set(roleIds);
  if (config.whitelistedRoles.length > 0) {
    return config.whitelistedRoles.some((roleId) => roles.has(roleId));
  }
  return !config.ignoredRoles.some((roleId) => roles.has(roleId));
}
