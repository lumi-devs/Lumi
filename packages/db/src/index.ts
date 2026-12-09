import { logger } from "@lumi/observability";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { Pool } from "pg";
import { createStatsHelpers } from "./analytics/index.js";
import { createCacheFacade } from "./cache.js";
import {
  createAudioHelpers,
  createLevelingHelpers,
  createModuleDataHelpers,
  createUtilityHelpers,
} from "./community/index.js";
import type { DbContext } from "./context.js";
import { createEconomyHelpers } from "./economy/index.js";
import {
  createModerationHelpers,
  createSecurityHelpers,
  createVerificationHelpers,
} from "./moderation/index.js";
import { createRoleHelpers, createRoleMenuHelpers } from "./roles/index.js";
import { createTicketsHelpers } from "./tickets/index.js";

let defaultPool: Pool | null = null;
let defaultPrisma: PrismaClient | null = null;
let poolMax = 10;

export function configureDatabase(options: { poolMax?: number }): void {
  if (options.poolMax !== undefined) poolMax = options.poolMax;
}

export function getDatabasePool(): Pool {
  if (!defaultPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not set.");
    }
    defaultPool = new Pool({ connectionString, max: poolMax });
    defaultPool.on("error", (error) => {
      logger.error("postgres pool error", { error });
    });
  }
  return defaultPool;
}

export function getPrismaClient(): PrismaClient {
  if (!defaultPrisma) {
    const pool = getDatabasePool();
    const adapter = new PrismaPg(pool);
    defaultPrisma = new PrismaClient({ adapter });
  }
  return defaultPrisma;
}

export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    return Reflect.get(getPrismaClient(), prop);
  },
});

export async function connectDatabase(): Promise<void> {
  await getPrismaClient().$connect();
}

export async function disconnectDatabase(): Promise<void> {
  try {
    if (defaultPrisma) {
      try {
        await defaultPrisma.$disconnect();
      } catch (error) {
        logger.error("prisma disconnect failed", { error });
      }
    }
    if (defaultPool) {
      try {
        await defaultPool.end();
      } catch (error) {
        logger.error("postgres pool shutdown failed", { error });
      }
    }
  } finally {
    defaultPrisma = null;
    defaultPool = null;
  }
}

export function createDatabaseServices(redis?: Redis) {
  const ctx: DbContext = {
    prisma,
    cache: createCacheFacade(redis),
  };

  return {
    cache: ctx.cache,
    leveling: createLevelingHelpers(ctx),
    economy: createEconomyHelpers(ctx),
    stats: createStatsHelpers(ctx),
    tickets: createTicketsHelpers(ctx),
    roleMenus: createRoleMenuHelpers(ctx),
    roles: createRoleHelpers(ctx),
    security: createSecurityHelpers(ctx),
    verification: createVerificationHelpers(ctx),
    utility: createUtilityHelpers(ctx),
    moderation: createModerationHelpers(ctx),
    audio: createAudioHelpers(prisma, redis),
    moduleData: createModuleDataHelpers(ctx),
  };
}

export type DatabaseServices = ReturnType<typeof createDatabaseServices>;

export type {
  CacheFacade,
  TieredRecordCache,
  TieredRecordCacheOptions,
} from "./cache.js";
export { createCacheFacade, createTieredRecordCache } from "./cache.js";
export type { DbContext } from "./context.js";
export { createSchedulerStore } from "./scheduler/index.js";
