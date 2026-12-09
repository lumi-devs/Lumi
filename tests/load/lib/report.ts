import { cpus, totalmem } from "node:os";
import type { PrismaClient } from "@prisma/client";
import type { DatabaseTarget, LoadTestOptions } from "./cli.js";
import type { SeedResult } from "./dataset.js";
import {
  type LatencySummary,
  mergeSamples,
  summariseLatency,
} from "./stats.js";
import type { LoadMetrics } from "./workload.js";

export const ReportSchemaVersion = 1;

export interface DatabaseCounters {
  readonly transactions: number;
  readonly rollbacks: number;
  readonly blocksRead: number;
  readonly blocksHit: number;
  readonly tuplesReturned: number;
  readonly tuplesFetched: number;
  readonly tuplesInserted: number;
  readonly tuplesUpdated: number;
  readonly tuplesDeleted: number;
  readonly deadlocks: number;
  readonly tempFiles: number;
  readonly tempBytes: number;
}

export interface StatementStat {
  readonly query: string;
  readonly calls: number;
  readonly meanMs: number;
  readonly totalMs: number;
  readonly rows: number;
}

export interface PoolStats {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
  readonly maxWaiting: number;
  readonly maxTotal: number;
}

export interface OperationReport {
  readonly name: string;
  readonly requests: number;
  readonly errors: number;
  readonly rateLimited: number;
  readonly errorRate: number;
  readonly requestsPerSecond: number;
  readonly latencyMs: LatencySummary;
  readonly errorSamples: Readonly<Record<string, number>>;
}

export interface LoadTestReport {
  readonly schemaVersion: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly elapsedMs: number;
  readonly database: DatabaseTarget & { readonly serverVersion: string };
  readonly config: {
    readonly guilds: number;
    readonly concurrency: number;
    readonly durationSeconds: number;
    readonly rpcUrl: string | null;
    readonly budgets: {
      readonly p95Ms: number;
      readonly p99Ms: number;
      readonly maxErrorRate: number;
    };
  };
  readonly environment: {
    readonly bun: string;
    readonly platform: string;
    readonly cpus: number;
    readonly totalMemoryBytes: number;
  };
  readonly seed: {
    readonly runId: string;
    readonly counts: SeedResult["counts"];
    readonly durationMs: number;
  };
  readonly startup: { readonly moduleEnablementMs: number };
  readonly operations: readonly OperationReport[];
  readonly totals: {
    readonly requests: number;
    readonly errors: number;
    readonly rateLimited: number;
    readonly requestsPerSecond: number;
    readonly errorRate: number;
    readonly latencyMs: LatencySummary;
  };
  readonly databaseStats: {
    readonly before: DatabaseCounters;
    readonly after: DatabaseCounters;
    readonly delta: DatabaseCounters;
    readonly pool: PoolStats;
    readonly statements: readonly StatementStat[] | null;
  };
  readonly breaches: readonly string[];
}

type RawCounters = {
  datname: string;
  xact_commit: bigint;
  xact_rollback: bigint;
  blks_read: bigint;
  blks_hit: bigint;
  tup_returned: bigint;
  tup_fetched: bigint;
  tup_inserted: bigint;
  tup_updated: bigint;
  tup_deleted: bigint;
  deadlocks: bigint;
  temp_files: bigint;
  temp_bytes: bigint;
};

function toCounters(row: RawCounters): DatabaseCounters {
  return {
    transactions: Number(row.xact_commit),
    rollbacks: Number(row.xact_rollback),
    blocksRead: Number(row.blks_read),
    blocksHit: Number(row.blks_hit),
    tuplesReturned: Number(row.tup_returned),
    tuplesFetched: Number(row.tup_fetched),
    tuplesInserted: Number(row.tup_inserted),
    tuplesUpdated: Number(row.tup_updated),
    tuplesDeleted: Number(row.tup_deleted),
    deadlocks: Number(row.deadlocks),
    tempFiles: Number(row.temp_files),
    tempBytes: Number(row.temp_bytes),
  };
}

function subtractCounters(
  before: DatabaseCounters,
  after: DatabaseCounters,
): DatabaseCounters {
  return {
    transactions: after.transactions - before.transactions,
    rollbacks: after.rollbacks - before.rollbacks,
    blocksRead: after.blocksRead - before.blocksRead,
    blocksHit: after.blocksHit - before.blocksHit,
    tuplesReturned: after.tuplesReturned - before.tuplesReturned,
    tuplesFetched: after.tuplesFetched - before.tuplesFetched,
    tuplesInserted: after.tuplesInserted - before.tuplesInserted,
    tuplesUpdated: after.tuplesUpdated - before.tuplesUpdated,
    tuplesDeleted: after.tuplesDeleted - before.tuplesDeleted,
    deadlocks: after.deadlocks - before.deadlocks,
    tempFiles: after.tempFiles - before.tempFiles,
    tempBytes: after.tempBytes - before.tempBytes,
  };
}

export interface DatabaseSnapshot {
  readonly counters: DatabaseCounters;
  readonly serverVersion: string;
}

export async function readDatabaseSnapshot(
  prisma: PrismaClient,
): Promise<DatabaseSnapshot> {
  const rows = await prisma.$queryRaw<RawCounters[]>`
    SELECT
      datname,
      xact_commit, xact_rollback,
      blks_read, blks_hit,
      tup_returned, tup_fetched, tup_inserted, tup_updated, tup_deleted,
      deadlocks, temp_files, temp_bytes
    FROM pg_stat_database WHERE datname = current_database()
  `;
  const version = await prisma.$queryRaw<Array<{ version: string }>>`
    SELECT version()
  `;
  const row = rows[0];
  if (!row) throw new Error("pg_stat_database returned no row.");
  return {
    counters: toCounters(row),
    serverVersion: version[0]?.version ?? "unknown",
  };
}

export async function readStatementStats(
  prisma: PrismaClient,
): Promise<StatementStat[] | null> {
  try {
    const rows = await prisma.$queryRaw<
      Array<{
        query: string;
        calls: bigint;
        mean_exec_time: number;
        total_exec_time: number;
        rows: bigint;
      }>
    >`
      SELECT left(query, 160) AS query, calls, mean_exec_time, total_exec_time, rows
      FROM pg_stat_statements
      WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      ORDER BY total_exec_time DESC
      LIMIT 10
    `;
    return rows.map((row) => ({
      query: row.query,
      calls: Number(row.calls),
      meanMs: row.mean_exec_time,
      totalMs: row.total_exec_time,
      rows: Number(row.rows),
    }));
  } catch {
    return null;
  }
}

export interface PoolLike {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
}

export function readPoolStats(
  pool: PoolLike,
  peak: { waiting: number; total: number },
): PoolStats {
  return {
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
    maxWaiting: peak.waiting,
    maxTotal: peak.total,
  };
}

export interface PeakTracker {
  readonly current: { waiting: number; total: number };
  stop(): void;
}

export function trackPoolPeak(pool: PoolLike, intervalMs = 250): PeakTracker {
  const current = { waiting: pool.waitingCount, total: pool.totalCount };
  const timer = setInterval(() => {
    current.waiting = Math.max(current.waiting, pool.waitingCount);
    current.total = Math.max(current.total, pool.totalCount);
  }, intervalMs);
  timer.unref();
  return { current, stop: () => clearInterval(timer) };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function summariseOperation(
  name: string,
  elapsedMs: number,
  entry: { samples: number[]; errors: number; rateLimited: number; requests: number; errorSamples: Map<string, number> },
): OperationReport {
  const seconds = elapsedMs / 1_000;
  return {
    name,
    requests: entry.requests,
    errors: entry.errors,
    rateLimited: entry.rateLimited,
    errorRate: entry.requests === 0 ? 0 : entry.errors / entry.requests,
    requestsPerSecond: entry.requests / seconds,
    latencyMs: summariseLatency(entry.samples),
    errorSamples: Object.fromEntries(entry.errorSamples),
  };
}

export interface ReportInput {
  readonly options: LoadTestOptions;
  readonly database: DatabaseTarget;
  readonly startedAt: Date;
  readonly elapsedMs: number;
  readonly seed: SeedResult;
  readonly moduleEnablementMs: number;
  readonly metrics: LoadMetrics;
  readonly before: DatabaseSnapshot;
  readonly after: DatabaseSnapshot;
  readonly pool: PoolStats;
  readonly statements: readonly StatementStat[] | null;
}

export function buildReport(input: ReportInput): LoadTestReport {
  const operations = input.metrics
    .entries()
    .map(([name, entry]) =>
      summariseOperation(name, input.elapsedMs, entry),
    )
    .sort((left, right) => right.requests - left.requests);

  const samples = mergeSamples(
    input.metrics.entries().map(([, entry]) => entry.samples),
  );
  const totals = input.metrics.totals();
  const seconds = input.elapsedMs / 1_000;
  const latencyMs = summariseLatency(samples);
  const errorRate = totals.requests === 0 ? 0 : totals.errors / totals.requests;

  const breaches: string[] = [];
  if (totals.requests === 0) {
    breaches.push("no requests completed");
  }
  if (latencyMs.p95 > input.options.p95Ms) {
    breaches.push(
      `p95 ${latencyMs.p95.toFixed(1)}ms exceeds ${input.options.p95Ms}ms`,
    );
  }
  if (latencyMs.p99 > input.options.p99Ms) {
    breaches.push(
      `p99 ${latencyMs.p99.toFixed(1)}ms exceeds ${input.options.p99Ms}ms`,
    );
  }
  if (errorRate > input.options.maxErrorRate) {
    breaches.push(
      `error rate ${(errorRate * 100).toFixed(2)}% exceeds ${(input.options.maxErrorRate * 100).toFixed(2)}%`,
    );
  }

  return {
    schemaVersion: ReportSchemaVersion,
    startedAt: input.startedAt.toISOString(),
    finishedAt: new Date(input.startedAt.getTime() + input.elapsedMs).toISOString(),
    elapsedMs: input.elapsedMs,
    database: { ...input.database, serverVersion: input.after.serverVersion },
    config: {
      guilds: input.options.guilds,
      concurrency: input.options.concurrency,
      durationSeconds: input.options.durationSeconds,
      rpcUrl: input.options.rpcUrl,
      budgets: {
        p95Ms: input.options.p95Ms,
        p99Ms: input.options.p99Ms,
        maxErrorRate: input.options.maxErrorRate,
      },
    },
    environment: {
      bun: Bun.version,
      platform: `${process.platform}/${process.arch}`,
      cpus: cpus().length,
      totalMemoryBytes: totalmem(),
    },
    seed: {
      runId: input.seed.runId,
      counts: input.seed.counts,
      durationMs: input.seed.durationMs,
    },
    startup: { moduleEnablementMs: round(input.moduleEnablementMs) },
    operations,
    totals: {
      requests: totals.requests,
      errors: totals.errors,
      rateLimited: totals.rateLimited,
      requestsPerSecond: totals.requests / seconds,
      errorRate,
      latencyMs,
    },
    databaseStats: {
      before: input.before.counters,
      after: input.after.counters,
      delta: subtractCounters(input.before.counters, input.after.counters),
      pool: input.pool,
      statements: input.statements,
    },
    breaches,
  };
}

function pad(value: string | number, width: number): string {
  return String(value).padEnd(width);
}

function formatMs(value: number): string {
  return value.toFixed(1);
}

export function formatSummary(report: LoadTestReport): string {
  const lines: string[] = [];
  lines.push(
    `target       ${report.database.host}/${report.database.database}`,
    `scale        ${report.config.guilds} guilds, ${report.config.concurrency} workers, ${(report.elapsedMs / 1_000).toFixed(1)}s`,
    `seed         ${report.seed.counts.guilds} guilds, ${report.seed.counts.guildModules} module rows, ${report.seed.counts.moderationCases} cases, ${report.seed.counts.reminders} reminders in ${(report.seed.durationMs / 1_000).toFixed(1)}s`,
    `boot scan    ${formatMs(report.startup.moduleEnablementMs)}ms`,
  );

  lines.push("");
  lines.push(
    `${pad("operation", 24)}${pad("n", 9)}${pad("req/s", 9)}${pad("p50", 9)}${pad("p95", 9)}${pad("p99", 9)}${pad("err", 7)}`,
  );
  for (const operation of report.operations) {
    lines.push(
      `${pad(operation.name, 24)}${pad(operation.requests, 9)}${pad(operation.requestsPerSecond.toFixed(0), 9)}${pad(formatMs(operation.latencyMs.p50), 9)}${pad(formatMs(operation.latencyMs.p95), 9)}${pad(formatMs(operation.latencyMs.p99), 9)}${pad(`${(operation.errorRate * 100).toFixed(1)}%`, 7)}`,
    );
  }
  lines.push("");
  lines.push(
    `total        ${report.totals.requests} requests, ${report.totals.requestsPerSecond.toFixed(0)}/s, p50 ${formatMs(report.totals.latencyMs.p50)}ms p95 ${formatMs(report.totals.latencyMs.p95)}ms p99 ${formatMs(report.totals.latencyMs.p99)}ms`,
    `errors       ${report.totals.errors} (${(report.totals.errorRate * 100).toFixed(2)}%), rate limited ${report.totals.rateLimited}`,
    `db delta     ${report.databaseStats.delta.transactions} transactions, ${report.databaseStats.delta.tuplesReturned} tuples out, ${report.databaseStats.delta.tuplesInserted} in, ${report.databaseStats.delta.deadlocks} deadlocks`,
    `db pool      max ${report.databaseStats.pool.maxTotal} connections, peak ${report.databaseStats.pool.maxWaiting} waiting`,
    `budget       p95 <= ${report.config.budgets.p95Ms}ms, p99 <= ${report.config.budgets.p99Ms}ms, errors <= ${(report.config.budgets.maxErrorRate * 100).toFixed(2)}%`,
  );
  if (report.config.rpcUrl) {
    lines.push(`rpc lane     ${report.config.rpcUrl}`);
  }
  if (report.breaches.length > 0) {
    lines.push("", "breaches:", ...report.breaches.map((breach) => `- ${breach}`));
  }
  return lines.join("\n");
}
