import { isSnowflake } from "@lumi/module-kit";
import { z } from "zod";
import { LevelingConfigKey } from "./constants.js";
import { LevelFormulas } from "./formulas.js";

export const AnnounceMessageDefault = "{user} reached level {level}!";

const SnowflakeSchema = z
  .string()
  .refine(isSnowflake, "Expected a Discord snowflake ID.");

const RoleRewardSchema = z.object({
  level: z.number().int().min(1),
  roleId: SnowflakeSchema,
  removePrevious: z.boolean().default(false),
});

const MultiplierRoleSchema = z.object({
  roleId: SnowflakeSchema,
  multiplier: z.number().gt(0).max(100),
});

const ChannelMultiplierSchema = z.object({
  channelId: SnowflakeSchema,
  multiplier: z.number().gt(0).max(100),
});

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
    .array(RoleRewardSchema)
    .max(100)
    .default([])
    .transform((rewards) => [...rewards].sort((a, b) => a.level - b.level)),
  roleStack: z.boolean().default(true),
  keepXpOnLeave: z.boolean().default(true),
  globalMultiplier: z.number().min(0).max(100).default(1),
  multiplierRoles: z.array(MultiplierRoleSchema).max(100).default([]),
  channelMultipliers: z.array(ChannelMultiplierSchema).max(100).default([]),
  ignoredChannels: z.array(SnowflakeSchema).max(100).default([]),
  whitelistedChannels: z.array(SnowflakeSchema).max(100).default([]),
  ignoredRoles: z.array(SnowflakeSchema).max(100).default([]),
  whitelistedRoles: z.array(SnowflakeSchema).max(100).default([]),
});

export type LevelingConfig = z.infer<typeof LevelingConfigSchema>;
export type LevelReward = LevelingConfig["roleRewards"][number];

interface ConfigServices {
  moduleConfig: {
    read(guildId: string, moduleName: string, key?: string): Promise<unknown>;
  };
  moduleName?: string;
}

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  integer: boolean,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(max, Math.max(min, value));
  return integer ? Math.trunc(clamped) : clamped;
}

function dedupeBy<T>(
  items: unknown,
  parseItem: (raw: unknown) => T | null,
  keyOf: (item: T) => string,
): T[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const raw of items) {
    const parsed = parseItem(raw);
    if (!parsed) continue;
    const key = keyOf(parsed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
    if (out.length >= 100) break;
  }
  return out;
}

export async function getLevelingConfig(
  services: ConfigServices,
  guildId: string,
): Promise<LevelingConfig> {
  const stored = await services.moduleConfig.read(guildId, LevelingConfigKey);
  const direct = LevelingConfigSchema.safeParse(stored ?? {});
  if (direct.success) return direct.data;
  const record =
    stored && typeof stored === "object" && !Array.isArray(stored)
      ? (stored as Record<string, unknown>)
      : {};
  const defaults = LevelingConfigSchema.parse({});

  return LevelingConfigSchema.parse({
    levelFormula: LevelingConfigSchema.shape.levelFormula.safeParse(
      record.levelFormula,
    ).success
      ? record.levelFormula
      : defaults.levelFormula,
    xpPerMessage: clampNumber(record.xpPerMessage, 1, 1000, defaults.xpPerMessage, true),
    cooldownSeconds: clampNumber(record.cooldownSeconds, 1, 3600, defaults.cooldownSeconds, true),
    voiceEnabled:
      typeof record.voiceEnabled === "boolean"
        ? record.voiceEnabled
        : defaults.voiceEnabled,
    voiceXpPerMinute: clampNumber(
      record.voiceXpPerMinute,
      1,
      1000,
      defaults.voiceXpPerMinute,
      true,
    ),
    announceEnabled:
      typeof record.announceEnabled === "boolean"
        ? record.announceEnabled
        : defaults.announceEnabled,
    announceChannel:
      typeof record.announceChannel === "string" &&
      isSnowflake(record.announceChannel)
        ? record.announceChannel
        : defaults.announceChannel,
    announceMessage: LevelingConfigSchema.shape.announceMessage.safeParse(
      record.announceMessage,
    ).success
      ? record.announceMessage
      : defaults.announceMessage,
    minMessageLength: clampNumber(
      record.minMessageLength,
      0,
      500,
      defaults.minMessageLength,
      true,
    ),
    roleRewards: dedupeBy(
      record.roleRewards,
      (raw) => {
        const parsed = RoleRewardSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
      (item) => String(item.level),
    ),
    roleStack:
      typeof record.roleStack === "boolean"
        ? record.roleStack
        : defaults.roleStack,
    keepXpOnLeave:
      typeof record.keepXpOnLeave === "boolean"
        ? record.keepXpOnLeave
        : defaults.keepXpOnLeave,
    globalMultiplier: clampNumber(
      record.globalMultiplier,
      0,
      100,
      defaults.globalMultiplier,
      false,
    ),
    multiplierRoles: dedupeBy(
      record.multiplierRoles,
      (raw) => {
        const parsed = MultiplierRoleSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
      (item) => item.roleId,
    ),
    channelMultipliers: dedupeBy(
      record.channelMultipliers,
      (raw) => {
        const parsed = ChannelMultiplierSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
      (item) => item.channelId,
    ),
    ignoredChannels: LevelingConfigSchema.shape.ignoredChannels.safeParse(
      record.ignoredChannels,
    ).success
      ? record.ignoredChannels
      : defaults.ignoredChannels,
    whitelistedChannels: LevelingConfigSchema.shape.whitelistedChannels.safeParse(
      record.whitelistedChannels,
    ).success
      ? record.whitelistedChannels
      : defaults.whitelistedChannels,
    ignoredRoles: LevelingConfigSchema.shape.ignoredRoles.safeParse(
      record.ignoredRoles,
    ).success
      ? record.ignoredRoles
      : defaults.ignoredRoles,
    whitelistedRoles: LevelingConfigSchema.shape.whitelistedRoles.safeParse(
      record.whitelistedRoles,
    ).success
      ? record.whitelistedRoles
      : defaults.whitelistedRoles,
  });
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
