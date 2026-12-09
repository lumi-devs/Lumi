import {
  type CacheRedis,
  createCache,
  type NamespacedCache,
} from "@lumi/cache";
import type { GuildSummary } from "./discord.js";
import type { CatalogModule } from "./modules.js";
import { getInvalidationBus, getRedis } from "./redis.js";

let dashboardCacheInstance: DashboardCache | null = null;

export interface DashboardCache {
  userGuilds: NamespacedCache<GuildSummary[]>;
  moduleCatalog: NamespacedCache<CatalogModule[]>;
  close(): Promise<void>;
}

function createCacheRedis(): CacheRedis {
  const redis = getRedis();
  return {
    async get(key: string) {
      return redis.get(key);
    },
    async set(key: string, value: string, _unit: "PX", ttlMs: number) {
      return redis.set(key, value, "PX", ttlMs);
    },
    async del(...keys: string[]) {
      if (keys.length === 0) return 0;
      return redis.del(...keys);
    },
  };
}

function createDashboardCache(): DashboardCache {
  const redis = createCacheRedis();
  const invalidation = getInvalidationBus();

  const userGuildsCache = createCache<GuildSummary[]>({
    redis,
    invalidation,
    defaultNegativeTtlMs: 5_000,
    l1MaxSize: 500,
    l1TtlMs: 5_000,
  }).namespace("userGuilds");

  const moduleCatalogCache = createCache<CatalogModule[]>({
    redis,
    invalidation,
    defaultNegativeTtlMs: 10_000,
    l1MaxSize: 200,
    l1TtlMs: 5_000,
  }).namespace("moduleCatalog");

  return {
    userGuilds: userGuildsCache,
    moduleCatalog: moduleCatalogCache,
    async close() {
      userGuildsCache.close();
      moduleCatalogCache.close();
      await invalidation.close();
    },
  };
}

export function getDashboardCache(): DashboardCache {
  if (dashboardCacheInstance) {
    return dashboardCacheInstance;
  }
  const cache = createDashboardCache();
  dashboardCacheInstance = cache;
  return cache;
}
