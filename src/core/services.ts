import { createCache, type NamespacedCache } from "@lumi/cache";
import { createDbHelpers, prisma as defaultPrisma } from "@lumi/db";
import {
  createHealthMonitor,
  type HealthMonitor,
  prometheusCacheMetrics,
} from "@lumi/observability";
import { PermitRepository } from "@lumi/permits";
import { InvalidationBus } from "@lumi/redis";
import { DistributedScheduler } from "@lumi/scheduler";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "discord.js";
import type { Redis } from "ioredis";
import {
  ConfigService,
  type GuildSettings,
} from "./ConfigService.js";

export interface CoreServicesOptions {
  client: Client;
  redis: Redis;
  prisma?: PrismaClient;
  cacheNamespace?: string;
}

export interface CoreServices {
  client: Client;
  redis: Redis;
  prisma: PrismaClient;
  helpers: ReturnType<typeof createDbHelpers>;
  invalidation: InvalidationBus;
  cacheRoot: NamespacedCache<unknown>;
  createNamespace: <T = unknown>(name: string) => NamespacedCache<T>;
  cache: NamespacedCache<GuildSettings>;
  configCache: NamespacedCache<GuildSettings>;
  permits: PermitRepository;
  configService: ConfigService;
  scheduler: DistributedScheduler;
  healthMonitor: HealthMonitor;
}

export function createCoreServices(options: CoreServicesOptions): CoreServices {
  const db = options.prisma ?? defaultPrisma;
  const invalidation = new InvalidationBus(options.redis);
  const cacheRoot = createCache<unknown>({
    redis: options.redis,
    invalidation,
    metrics: prometheusCacheMetrics,
    defaultTtlMs: 60_000,
    defaultNegativeTtlMs: 15_000,
  }).namespace(options.cacheNamespace ?? process.env.CACHE_NAMESPACE ?? "lumi");
  const cache = cacheRoot as NamespacedCache<GuildSettings>;
  const configCache = cacheRoot.namespace(
    "config",
  ) as NamespacedCache<GuildSettings>;
  const helpers = createDbHelpers(options.redis);

  return {
    client: options.client,
    redis: options.redis,
    prisma: db,
    helpers,
    invalidation,
    cacheRoot,
    createNamespace: <T = unknown>(name: string) =>
      cacheRoot.namespace(name) as NamespacedCache<T>,
    cache,
    configCache,
    permits: new PermitRepository(db, options.redis),
    configService: new ConfigService({
      prisma: db,
      cache: configCache,
      invalidation,
    }),
    scheduler: new DistributedScheduler(options.redis),
    healthMonitor: createHealthMonitor(),
  };
}
