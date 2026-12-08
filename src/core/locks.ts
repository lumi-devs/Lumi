import { createKeys } from "@lumi/redis";
import type { Redis } from "ioredis";

const keys = createKeys();

export async function isModuleLocked(
  redis: Redis,
  guildId: string,
  moduleName: string,
): Promise<boolean> {
  const value = await redis.get(keys.moduleLock(guildId, moduleName));
  return value !== null;
}

export async function isPanicLocked(
  redis: Redis,
  guildId: string,
): Promise<boolean> {
  let raw: string | null;
  try {
    raw = await redis.get(keys.panic(guildId));
  } catch {
    return false;
  }
  if (!raw) return false;
  try {
    const state = JSON.parse(raw) as { until?: unknown };
    return typeof state.until === "number" && state.until > Date.now();
  } catch {
    return false;
  }
}
