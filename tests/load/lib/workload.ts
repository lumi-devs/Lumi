import type { NamespacedCache } from "@lumi/cache";
import type { DatabaseServices } from "@lumi/db";
import type { PrismaClient } from "@prisma/client";
import { buildDueWhere } from "../../../modules/utility/reminders/policy.js";
import type { ConfigService } from "../../../src/core/ConfigService.js";
import {
  moderatorIdFor,
  targetIdFor,
} from "./dataset.js";
import {
  pickWeighted,
  type WeightedOperation,
} from "./stats.js";

export type OperationOutcome = "ok" | "rate_limited";

export interface RpcTarget {
  readonly baseUrl: string;
  readonly token: string;
  readonly timeoutMs: number;
}

export interface WorkloadContext {
  readonly prisma: PrismaClient;
  readonly db: DatabaseServices;
  readonly configService: ConfigService;
  readonly configCache: Pick<NamespacedCache<unknown>, "delete">;
  readonly guildIds: readonly string[];
  readonly messageMarker: string;
  readonly rpc: RpcTarget | null;
}

const DirectOperations: readonly WeightedOperation[] = [
  { name: "config.read", weight: 38 },
  { name: "config.invalidate", weight: 2 },
  { name: "module.enablement", weight: 20 },
  { name: "cases.list", weight: 20 },
  { name: "scheduler.enqueue", weight: 10 },
  { name: "scheduler.claim", weight: 10 },
];

const RpcOperations: readonly WeightedOperation[] = [
  { name: "config.read", weight: 28 },
  { name: "config.invalidate", weight: 2 },
  { name: "module.enablement", weight: 15 },
  { name: "cases.list", weight: 15 },
  { name: "scheduler.enqueue", weight: 8 },
  { name: "scheduler.claim", weight: 7 },
  { name: "rpc.modules", weight: 15 },
  { name: "rpc.status", weight: 10 },
];

export function operationsFor(rpcEnabled: boolean): readonly WeightedOperation[] {
  return rpcEnabled ? RpcOperations : DirectOperations;
}

export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

async function callRpc(
  target: RpcTarget,
  path: string,
): Promise<OperationOutcome> {
  const response = await fetch(`${target.baseUrl}${path}`, {
    headers: { authorization: `Bearer ${target.token}` },
    signal: AbortSignal.timeout(target.timeoutMs),
  });
  await response.arrayBuffer();
  if (response.status === 429) return "rate_limited";
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${path}`);
  }
  return "ok";
}

export async function runOperation(
  name: string,
  guildId: string,
  context: WorkloadContext,
): Promise<OperationOutcome> {
  switch (name) {
    case "config.read": {
      await context.configService.get(guildId, "prefix");
      return "ok";
    }
    case "config.invalidate": {
      // The dashboard invalidation route deletes the cache entry and publishes
      // an invalidation; the next read repopulates from Postgres.
      await context.configCache.delete(guildId);
      return "ok";
    }
    case "module.enablement": {
      // The same projection query `guildSync.syncModules` uses per guild.
      await context.prisma.guildModule.findMany({
        where: { guildId },
        select: { module: true, enabled: true },
      });
      return "ok";
    }
    case "cases.list": {
      await context.db.moderation.listForTarget(
        guildId,
        targetIdFor(guildId),
        0,
        25,
      );
      return "ok";
    }
    case "scheduler.enqueue": {
      await context.db.utility.reminders.create({
        guildId,
        userId: moderatorIdFor(guildId),
        channelId: null,
        message: context.messageMarker,
        remindAt: new Date(Date.now() - 1_000),
        recurringCron: null,
      });
      return "ok";
    }
    case "scheduler.claim": {
      const now = new Date();
      const due = await context.db.utility.reminders.findDue(
        buildDueWhere(now),
        1,
      );
      const reminder = due[0];
      if (!reminder) return "ok";
      const claimed = await context.db.utility.reminders.claim(
        reminder.id,
        reminder.status,
        now,
      );
      if (claimed.count === 1) {
        await context.db.utility.reminders.markDelivered(reminder.id, now);
      }
      return "ok";
    }
    case "rpc.modules": {
      if (!context.rpc) throw new Error("RPC lane is not configured.");
      return callRpc(context.rpc, `/api/v1/guilds/${guildId}/modules`);
    }
    case "rpc.status": {
      if (!context.rpc) throw new Error("RPC lane is not configured.");
      return callRpc(context.rpc, "/api/v1/status");
    }
    default:
      throw new Error(`Unknown operation "${name}".`);
  }
}

export interface OperationMetrics {
  readonly samples: number[];
  requests: number;
  errors: number;
  rateLimited: number;
  readonly errorSamples: Map<string, number>;
}

export class LoadMetrics {
  private readonly operations = new Map<string, OperationMetrics>();

  record(
    name: string,
    durationMs: number,
    outcome: OperationOutcome,
  ): void {
    const metrics = this.forOperation(name);
    metrics.requests += 1;
    if (outcome === "rate_limited") {
      metrics.rateLimited += 1;
      return;
    }
    metrics.samples.push(durationMs);
  }

  recordError(name: string, error: unknown): void {
    const metrics = this.forOperation(name);
    metrics.requests += 1;
    metrics.errors += 1;
    const message = error instanceof Error ? error.message : String(error);
    const key = message.slice(0, 160);
    metrics.errorSamples.set(key, (metrics.errorSamples.get(key) ?? 0) + 1);
  }

  entries(): Array<[string, OperationMetrics]> {
    return [...this.operations.entries()];
  }

  totals(): {
    requests: number;
    errors: number;
    rateLimited: number;
    samples: number;
  } {
    let requests = 0;
    let errors = 0;
    let rateLimited = 0;
    let samples = 0;
    for (const metrics of this.operations.values()) {
      requests += metrics.requests;
      errors += metrics.errors;
      rateLimited += metrics.rateLimited;
      samples += metrics.samples.length;
    }
    return { requests, errors, rateLimited, samples };
  }

  private forOperation(name: string): OperationMetrics {
    const existing = this.operations.get(name);
    if (existing) return existing;
    const created: OperationMetrics = {
      samples: [],
      requests: 0,
      errors: 0,
      rateLimited: 0,
      errorSamples: new Map(),
    };
    this.operations.set(name, created);
    return created;
  }
}

export interface WorkerOptions {
  readonly operations: readonly WeightedOperation[];
  readonly context: WorkloadContext;
  readonly deadline: number;
  readonly seed: number;
  readonly metrics: LoadMetrics;
}

export async function runWorker(options: WorkerOptions): Promise<void> {
  const random = createRandom(options.seed);
  const { context, metrics } = options;
  const guildCount = context.guildIds.length;

  while (Date.now() < options.deadline) {
    const name = pickWeighted(options.operations, random());
    const guildId = context.guildIds[Math.floor(random() * guildCount)]!;
    const startedAt = performance.now();
    try {
      const outcome = await runOperation(name, guildId, context);
      metrics.record(name, performance.now() - startedAt, outcome);
    } catch (error) {
      metrics.recordError(name, error);
    }
  }
}
