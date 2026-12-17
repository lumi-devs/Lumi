import type { NamespacedCache } from "@lumi/cache";
import { TTL } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import type { HealthMonitor } from "@lumi/observability";
import type { DistributedScheduler } from "@lumi/scheduler";
import type { PrismaClient } from "@prisma/client";
import type { Client } from "discord.js";
import type { Redis } from "ioredis";

export interface CoreHealthOptions {
  healthMonitor: HealthMonitor;
  prisma: PrismaClient;
  redis: Redis;
  client: Client;
  moduleLoader: Pick<ModuleLoader, "listAll">;
  cacheRoot: NamespacedCache<unknown>;
  scheduler: DistributedScheduler;
  clusterId: number;
}

export function registerCoreHealthChecks(options: CoreHealthOptions): void {
  const {
    healthMonitor,
    prisma,
    redis,
    client,
    moduleLoader,
    cacheRoot,
    scheduler,
    clusterId,
  } = options;

  healthMonitor.register({
    name: "postgres",
    check: async () => {
      try {
        await prisma.$queryRaw`SELECT 1`;
        return { healthy: true, details: "connected" };
      } catch (error) {
        return {
          healthy: false,
          details: error instanceof Error ? error.message : "query failed",
        };
      }
    },
  });

  healthMonitor.register({
    name: "redis",
    check: async () => {
      try {
        const pong = await redis.ping();
        return {
          healthy: redis.status === "ready" && pong === "PONG",
          details:
            pong === "PONG" ? redis.status : `${redis.status} (ping=${pong})`,
        };
      } catch (error) {
        return {
          healthy: false,
          details:
            error instanceof Error ? error.message : "redis check failed",
        };
      }
    },
  });

  healthMonitor.register({
    name: "gateway",
    check: async () => ({
      healthy: client.isReady(),
      details: client.user?.tag ?? "not ready",
    }),
  });

  healthMonitor.register({
    name: "modules",
    check: async () => {
      const loaded = moduleLoader.listAll().length;
      return { healthy: loaded > 0, details: `${loaded} module(s) loaded` };
    },
  });

  healthMonitor.register({
    name: "cache",
    check: async () => {
      const key = `probe:${clusterId}`;
      const value = `${Date.now()}`;
      try {
        await cacheRoot.set(key, value, TTL.cacheL1);
        const readBack = await cacheRoot.getOrLoad<string>(
          key,
          TTL.cacheL1,
          async () => null,
        );
        return {
          healthy: readBack === value,
          details: readBack === value ? "ok" : "mismatch",
        };
      } finally {
        await cacheRoot.delete(key).catch(() => {});
      }
    },
  });

  healthMonitor.register({
    name: "scheduler",
    check: async () => {
      const status = scheduler.status();
      return {
        healthy: status.started,
        details: `${status.jobs} job(s), ${status.running} running`,
      };
    },
  });
}
