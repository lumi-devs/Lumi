#!/usr/bin/env bun
import {
  connectDatabase,
  disconnectDatabase,
  getDatabasePool,
} from "@lumi/db";
import { createModuleLoader } from "@lumi/module-runtime";
import { logger } from "@lumi/observability";
import { Client } from "discord.js";
import Redis from "ioredis";
import { createGuildSync } from "../../src/core/guildSync.js";
import { redisOptionsFromEnv } from "../../src/core/redis.js";
import { createCoreServices } from "../../src/core/services.js";
import {
  assertTestDatabase,
  parseLoadTestOptions,
} from "./lib/cli.js";
import {
  cleanupDataset,
  createRunId,
  MODULE_SEEDS,
  type SeedResult,
  seedDataset,
} from "./lib/dataset.js";
import {
  buildReport,
  formatSummary,
  readDatabaseSnapshot,
  readPoolStats,
  readStatementStats,
  trackPoolPeak,
} from "./lib/report.js";
import { LoadMetrics, operationsFor, runWorker } from "./lib/workload.js";

/**
 * Synthetic-guild load harness.
 *
 * Seeds disposable guild, module, moderation, and reminder rows into a test
 * Postgres database, then exercises the real config, module-projection, case,
 * and reminder queue code paths with a fixed worker pool. An optional RPC lane
 * drives the bot's dashboard API when a live instance is available.
 *
 *   DATABASE_URL=postgresql://lumi:lumi@localhost:55432/lumi_loadtest \
 *   REDIS_URL=redis://localhost:56379/0 \
 *   bun tests/load/synthetic.ts --guilds 1000 --concurrency 32 --duration 30
 *
 * The harness refuses non-disposable databases, deletes every row it seeded,
 * writes JSON results, and exits non-zero when a latency or error budget is
 * exceeded. It measures database and cache paths, not Discord gateway load.
 */
const CacheNamespace = "lumi-loadtest";

function log(line: string): void {
  console.log(line);
}

async function clearLoadTestCache(redis: Redis): Promise<number> {
  const keys = await redis.keys(`${CacheNamespace}:*`);
  if (keys.length === 0) return 0;
  let removed = 0;
  for (let index = 0; index < keys.length; index += 500) {
    removed += await redis.del(...keys.slice(index, index + 500));
  }
  return removed;
}

function enableModuleSeeds(): ReadonlyArray<{
  name: string;
  defaultEnabled: boolean;
}> {
  return MODULE_SEEDS.map((module) => ({
    name: module.name,
    defaultEnabled: module.defaultEnabled,
  }));
}

async function main(): Promise<void> {
  const options = parseLoadTestOptions(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required.");
  }
  const target = assertTestDatabase(databaseUrl);

  const runId = createRunId();
  const redis = new Redis({
    ...redisOptionsFromEnv(),
    maxRetriesPerRequest: 3,
    lazyConnect: true,
  });
  await redis.connect();
  await redis.ping();

  await connectDatabase();

  const core = createCoreServices({
    client: new Client({ intents: [] }),
    redis,
    clusterId: 0,
    cacheNamespace: CacheNamespace,
  });
  const moduleLoader = createModuleLoader({ botVersion: "2.0.0-loadtest" });
  const guildSync = createGuildSync({
    prisma: core.prisma,
    permits: core.permits,
    moduleLoader,
    logger,
  });

  const peak = trackPoolPeak(getDatabasePool());
  let seed: SeedResult | null = null;

  try {
    log(`target       ${target.host}/${target.database}`);
    log(`run          ${runId}`);

    const stale = await cleanupDataset(core.prisma);
    if (stale.guilds > 0 || stale.moderationCases > 0 || stale.reminders > 0) {
      log(
        `pruned       ${stale.guilds} guilds, ${stale.moderationCases} cases, ${stale.reminders} reminders from earlier runs`,
      );
    }

    log(`seeding      ${options.guilds} guilds...`);
    seed = await seedDataset(core.prisma, options.guilds, runId);
    log(
      `seeded       ${seed.counts.guilds} guilds, ${seed.counts.guildModules} module rows, ${seed.counts.moderationCases} cases, ${seed.counts.reminders} reminders in ${(seed.durationMs / 1_000).toFixed(1)}s`,
    );

    // Fresh synthetic rows would otherwise be measured against stale planner
    // statistics (and bloat left by earlier runs).
    const vacuumStartedAt = performance.now();
    await core.prisma.$executeRaw`
      VACUUM (ANALYZE) guilds, guild_modules, moderation_cases, reminders
    `;
    log(
      `vacuum       analyzed synthetic tables in ${(performance.now() - vacuumStartedAt).toFixed(1)}ms`,
    );

    const enablementStartedAt = performance.now();
    await guildSync.seedModuleEnablement(enableModuleSeeds());
    const moduleEnablementMs = performance.now() - enablementStartedAt;
    log(
      `boot scan    module enablement projection in ${moduleEnablementMs.toFixed(1)}ms`,
    );

    const before = await readDatabaseSnapshot(core.prisma);
    const metrics = new LoadMetrics();
    const startedAt = new Date();
    const deadline = startedAt.getTime() + options.durationSeconds * 1_000;
    const context = {
      prisma: core.prisma,
      db: core.db,
      configService: core.configService,
      configCache: core.configCache,
      guildIds: seed.guildIds,
      messageMarker: `loadtest:${runId}:enqueued`,
      rpc: options.rpcUrl
        ? {
            baseUrl: options.rpcUrl,
            token: options.rpcToken ?? "",
            timeoutMs: options.requestTimeoutMs,
          }
        : null,
    };

    log(
      `running      ${options.durationSeconds}s with ${options.concurrency} workers${options.rpcUrl ? `, RPC ${options.rpcUrl}` : ""}`,
    );
    await Promise.all(
      Array.from({ length: options.concurrency }, (_, index) =>
        runWorker({
          operations: operationsFor(options.rpcUrl !== null),
          context,
          deadline,
          seed: index + 1,
          metrics,
        }),
      ),
    );
    const elapsedMs = Math.max(1, Date.now() - startedAt.getTime());

    peak.stop();
    const after = await readDatabaseSnapshot(core.prisma);
    const statements = await readStatementStats(core.prisma);
    const pool = readPoolStats(getDatabasePool(), peak.current);

    const report = buildReport({
      options,
      database: target,
      startedAt,
      elapsedMs,
      seed,
      moduleEnablementMs,
      metrics,
      before,
      after,
      pool,
      statements,
    });

    await Bun.write(
      options.outputFile,
      `${JSON.stringify(report, null, 2)}\n`,
    );
    log("");
    log(formatSummary(report));
    log(`results      ${options.outputFile}`);

    if (report.breaches.length > 0) {
      console.error(
        `Load test failed:\n${report.breaches.map((breach) => `- ${breach}`).join("\n")}`,
      );
      process.exitCode = 1;
    }
  } finally {
    peak.stop();
    try {
      const removed = await cleanupDataset(core.prisma);
      if (seed) {
        log(
          `cleaned      ${removed.guilds} guilds, ${removed.moderationCases} cases, ${removed.reminders} reminders`,
        );
      }
    } catch (error) {
      console.error("cleanup failed", error);
      process.exitCode = 1;
    }
    const cacheKeys = await clearLoadTestCache(redis).catch(() => 0);
    if (cacheKeys > 0) log(`cleaned      ${cacheKeys} cache keys`);
    await core.invalidation.close();
    core.cacheRoot.close();
    await redis.quit().catch(() => undefined);
    await disconnectDatabase();
  }
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
