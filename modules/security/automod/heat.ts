import type { ModuleServices } from "@lumi/module-kit";
import { similarity, withKeyLock } from "@lumi/module-kit";
import {
  deleteStored,
  getStoredJson,
  securityKey,
  setStoredJson,
} from "../../shared/security.js";
import type { AutomodConfig } from "./config.js";
import { ruleSettings } from "./rules.js";

const HeatTtlSeconds = 86_400;
const LastSnippetTtlMs = 600_000;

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

function heatIndexKey(guildId: string): string {
  return securityKey("automod", "heat-index", guildId);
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
  await services.db.cache
    .sAdd(heatIndexKey(guildId), userId)
    .catch(() => 0);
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
  await setStoredJson(services, key, { heat, at: now }, HeatTtlSeconds);
  await indexHeatMember(services, guildId, userId);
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

export interface HeatResetResult {
  readonly cleared: number;
  readonly scope: "guild" | "member";
}

/**
 * Clears a single member's heat, or every tracked member's heat when no user is
 * given. Guild scope also clears the mention flood window.
 */
export async function resetAutomodHeat(
  services: ModuleServices,
  guildId: string,
  userId?: string,
): Promise<HeatResetResult> {
  const cache = services.db.cache;
  if (userId) {
    await deleteStored(services, heatKey(guildId, userId));
    await deleteStored(services, lastMessageKey(guildId, userId));
    await cache.sRem(heatIndexKey(guildId), userId).catch(() => 0);
    return { cleared: 1, scope: "member" };
  }

  const tracked = await cache
    .sMembers(heatIndexKey(guildId))
    .catch(() => [] as string[]);
  for (const memberId of tracked) {
    await deleteStored(services, heatKey(guildId, memberId));
    await deleteStored(services, lastMessageKey(guildId, memberId));
  }
  await cache.del(heatIndexKey(guildId)).catch(() => undefined);
  await deleteStored(services, mentionWindowKey(guildId));
  return { cleared: tracked.length, scope: "guild" };
}
