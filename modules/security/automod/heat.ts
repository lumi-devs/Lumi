import type { ModuleServices } from "@lumi/module-kit";
import { mapWithConcurrency, similarity, withKeyLock } from "@lumi/module-kit";
import {
  deleteStored,
  getStoredJson,
  securityKey,
  setStoredJson,
} from "../../shared/security.js";
import type { AutomodConfig } from "./config.js";
import { ruleSettings } from "./rules.js";

const HeatTtlSeconds = 86_400;
const HeatTtlMs = HeatTtlSeconds * 1000;
const LastSnippetTtlMs = 600_000;
const HeatIndexBatchSize = 200;

interface HeatState {
  heat: number;
  at: number;
}

export function heatKey(guildId: string, userId: string): string {
  return securityKey("automod", "heat", guildId, userId);
}

function lastMessageKey(guildId: string, userId: string): string {
  return securityKey("automod", "last", guildId, userId);
}

function heatIndexBucket(now = Date.now()): number {
  return Math.floor(now / HeatTtlMs);
}

function heatIndexKey(guildId: string, bucket: number): string {
  return securityKey("automod", "heat-index", guildId, bucket);
}

function mentionWindowKey(guildId: string): string {
  return securityKey("automod", "mentions", guildId);
}

function computeDecayedHeat(
  stored: HeatState | null | undefined,
  decayPerMinute: number,
  now = Date.now(),
): number {
  if (!stored) return 0;
  const elapsedMinutes = Math.max(0, Math.floor((now - stored.at) / 60_000));
  return Math.max(0, stored.heat - elapsedMinutes * decayPerMinute);
}

export async function readHeat(
  services: ModuleServices,
  guildId: string,
  userId: string,
  decayPerMinute: number,
): Promise<number> {
  const stored = await getStoredJson<HeatState>(
    services,
    heatKey(guildId, userId),
  );
  return computeDecayedHeat(stored, decayPerMinute);
}

interface HeatUpdate {
  heat: number;
  previous: number;
}

async function indexHeatMember(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<void> {
  const cache = services.db.cache;
  const bucket = heatIndexBucket();
  await Promise.all([
    cache.sAdd(heatIndexKey(guildId, bucket), userId).catch(() => 0),
    cache.del(heatIndexKey(guildId, bucket - 2)).catch(() => undefined),
  ]);
}

async function removeHeatIndexMember(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<void> {
  const cache = services.db.cache;
  const bucket = heatIndexBucket();
  await Promise.all([
    cache.sRem(heatIndexKey(guildId, bucket), userId).catch(() => 0),
    cache.sRem(heatIndexKey(guildId, bucket - 1), userId).catch(() => 0),
  ]);
}

async function readHeatIndex(
  services: ModuleServices,
  guildId: string,
  buckets: readonly number[],
): Promise<string[]> {
  const cache = services.db.cache;
  const members = new Set<string>();
  for (const bucket of buckets) {
    const indexKey = heatIndexKey(guildId, bucket);
    const indexed = await cache.sMembers(indexKey).catch(() => [] as string[]);
    for (let i = 0; i < indexed.length; i += HeatIndexBatchSize) {
      const batch = indexed.slice(i, i + HeatIndexBatchSize);
      const keys = batch.map((id) => heatKey(guildId, id));
      let stored: Map<string, HeatState | null>;
      try {
        stored = await cache.getMany<HeatState>(keys);
      } catch {
        for (const memberId of batch) members.add(memberId);
        continue;
      }
      const stale: string[] = [];
      for (let j = 0; j < batch.length; j += 1) {
        const memberId = batch[j]!;
        if (stored.get(keys[j]!)) members.add(memberId);
        else stale.push(memberId);
      }
      if (stale.length > 0) {
        await cache.sRem(indexKey, stale).catch(() => 0);
      }
    }
  }
  return [...members];
}

async function updateHeat(
  services: ModuleServices,
  guildId: string,
  userId: string,
  delta: number,
  decayPerMinute: number,
): Promise<HeatUpdate> {
  const key = heatKey(guildId, userId);
  const stored = await getStoredJson<HeatState>(services, key);
  const now = Date.now();
  const previous = computeDecayedHeat(stored, decayPerMinute, now);
  const heat = previous + delta;
  if (heat > 0) {
    await setStoredJson(services, key, { heat, at: now }, HeatTtlSeconds);
    await indexHeatMember(services, guildId, userId);
  } else if (stored) {
    await deleteStored(services, key);
    await removeHeatIndexMember(services, guildId, userId);
  }
  return { heat, previous };
}

export async function processUserHeat(
  services: ModuleServices,
  guildId: string,
  userId: string,
  content: string,
  filterHeat: number,
  panicActive: boolean,
  config: AutomodConfig,
): Promise<HeatUpdate> {
  const lastKey = lastMessageKey(guildId, userId);
  const lockKey = securityKey("automod", "heat-lock", guildId, userId);
  const snippet = content.slice(0, 500);
  const duplicate = ruleSettings(config, "duplicate");
  const similar = ruleSettings(config, "similar");

  let acquired = false;
  const locked = await withKeyLock(
    services,
    lockKey,
    async () => {
      acquired = true;
      const previous = (await services.db.cache.getString(lastKey)) ?? "";
      let heat = filterHeat;
      if (
        config.perDuplicate > 0 &&
        duplicate.enabled &&
        duplicate.punish &&
        previous &&
        previous === snippet
      ) {
        heat += config.perDuplicate;
      }
      if (
        config.perSimilar > 0 &&
        similar.enabled &&
        similar.punish &&
        previous
      ) {
        const score = similarity(previous, content);
        if (score >= config.similarityThreshold) {
          heat += config.perSimilar;
        }
      }
      await services.db.cache.setString(lastKey, snippet, LastSnippetTtlMs);

      if (config.multiplierEnabled && panicActive) {
        heat = Math.round(heat * config.multiplierBase);
      }

      return updateHeat(services, guildId, userId, heat, config.decayPerMinute);
    },
    { lockTtlMs: 5_000, deadlineMs: 2_000 },
  ).catch((error) => {
    if (acquired) throw error;
    return null;
  });

  if (locked !== null) return locked;

  services.observability?.logger?.warn?.("automod heat lock unavailable", {
    guildId,
    userId,
  });
  return {
    heat:
      config.multiplierEnabled && panicActive
        ? Math.round(filterHeat * config.multiplierBase)
        : filterHeat,
    previous: 0,
  };
}

export async function clearUserHeat(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<boolean> {
  const hadHeat =
    (await getStoredJson<HeatState>(services, heatKey(guildId, userId))) !==
    null;
  await Promise.all([
    deleteStored(services, heatKey(guildId, userId)),
    deleteStored(services, lastMessageKey(guildId, userId)),
    removeHeatIndexMember(services, guildId, userId),
  ]);
  return hadHeat;
}

export interface HeatResetResult {
  readonly cleared: number;
  readonly scope: "guild" | "member";
}

export async function resetAutomodHeat(
  services: ModuleServices,
  guildId: string,
  userId?: string,
): Promise<HeatResetResult> {
  const cache = services.db.cache;
  if (userId) {
    await clearUserHeat(services, guildId, userId);
    return { cleared: 1, scope: "member" };
  }

  const bucket = heatIndexBucket();
  const buckets = [bucket, bucket - 1];
  const tracked = await readHeatIndex(services, guildId, buckets);
  await mapWithConcurrency(
    tracked,
    20,
    async (memberId) => {
      await Promise.all([
        deleteStored(services, heatKey(guildId, memberId)),
        deleteStored(services, lastMessageKey(guildId, memberId)),
      ]);
    },
  );
  await Promise.all([
    ...buckets.map((liveBucket) =>
      cache.del(heatIndexKey(guildId, liveBucket)).catch(() => undefined),
    ),
    deleteStored(services, mentionWindowKey(guildId)),
  ]);
  return { cleared: tracked.length, scope: "guild" };
}
