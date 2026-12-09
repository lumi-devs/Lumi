import { createCache, type NamespacedCache } from "@lumi/cache";
import {
  createDatabaseServices,
  createSchedulerStore,
  prisma as defaultPrisma,
} from "@lumi/db";
import { TTL } from "@lumi/module-kit";
import {
  createHealthMonitor,
  type HealthMonitor,
  prometheusCacheMetrics,
} from "@lumi/observability";
import { PermitRepository } from "@lumi/permits";
import { InvalidationBus } from "@lumi/redis";
import { DistributedScheduler } from "@lumi/scheduler";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import {
  ConfigService,
  type GuildSettings,
  registerCoreConfigDefaults,
} from "./ConfigService.js";

export interface CoreServicesOptions {
  redis: Redis;
  prisma?: PrismaClient;
  cacheNamespace?: string;
  clusterId?: number;
}

export interface CoreServices {
  prisma: PrismaClient;
  db: ReturnType<typeof createDatabaseServices>;
  invalidation: InvalidationBus;
  cacheRoot: NamespacedCache<unknown>;
  configCache: NamespacedCache<GuildSettings>;
  permits: PermitRepository;
  configService: ConfigService;
  scheduler: DistributedScheduler;
  healthMonitor: HealthMonitor;
}

export function createCoreServices(options: CoreServicesOptions): CoreServices {
  const prisma = options.prisma ?? defaultPrisma;
  const invalidation = new InvalidationBus(options.redis);
  const cacheRoot = createCache<unknown>({
    redis: options.redis,
    invalidation,
    metrics: prometheusCacheMetrics,
    defaultNegativeTtlMs: TTL.cacheNegative,
    l1TtlMs: TTL.cacheL1,
  }).namespace(options.cacheNamespace ?? "lumi");
  const configCache = cacheRoot.namespace(
    "config",
  ) as NamespacedCache<GuildSettings>;
  const db = createDatabaseServices(options.redis);
  const configService = new ConfigService({ prisma, cache: configCache });
  registerCoreConfigDefaults(configService);

  return {
    prisma,
    db,
    invalidation,
    cacheRoot,
    configCache,
    permits: new PermitRepository(
      prisma,
      options.redis,
      cacheRoot.namespace("permits"),
    ),
    configService,
    scheduler: new DistributedScheduler(options.redis, options.clusterId ?? 0, {
      store: createSchedulerStore(prisma),
    }),
    healthMonitor: createHealthMonitor(),
  };
}
