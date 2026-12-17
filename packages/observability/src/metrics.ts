import {
  Counter,
  collectDefaultMetrics,
  Gauge,
  Histogram,
  Registry,
} from "prom-client";

export const registry = new Registry();

collectDefaultMetrics({ register: registry });

export const cacheL1Hits = new Counter({
  name: "lumi_cache_l1_hits_total",
  help: "Cache reads served from the in-process L1.",
  labelNames: ["cache"] as const,
  registers: [registry],
});

export const cacheL2Hits = new Counter({
  name: "lumi_cache_l2_hits_total",
  help: "Cache reads served from Redis.",
  labelNames: ["cache"] as const,
  registers: [registry],
});

export const cacheMisses = new Counter({
  name: "lumi_cache_misses_total",
  help: "Cache reads that had to load from the source.",
  labelNames: ["cache"] as const,
  registers: [registry],
});

export const cacheWrites = new Counter({
  name: "lumi_cache_writes_total",
  help: "Values written to Redis.",
  labelNames: ["cache"] as const,
  registers: [registry],
});

export const cacheEvictions = new Counter({
  name: "lumi_cache_evictions_total",
  help: "Entries evicted from the in-process LRU.",
  labelNames: ["cache"] as const,
  registers: [registry],
});

export const cacheInvalidations = new Counter({
  name: "lumi_cache_invalidations_total",
  help: "Cache keys invalidated.",
  labelNames: ["cache"] as const,
  registers: [registry],
});

export const cacheFillDuration = new Histogram({
  name: "lumi_cache_fill_duration_seconds",
  help: "Time spent loading cache misses.",
  labelNames: ["cache"] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registry],
});

export const cacheStaleWrites = new Counter({
  name: "lumi_cache_stale_writes_total",
  help: "Loads discarded because the key was invalidated mid-flight.",
  labelNames: ["cache"] as const,
  registers: [registry],
});

export const commandsExecuted = new Counter({
  name: "lumi_commands_executed_total",
  help: "Slash and prefix commands executed.",
  labelNames: ["command", "module", "status"] as const,
  registers: [registry],
});

export const commandDurationSeconds = new Histogram({
  name: "lumi_command_duration_seconds",
  help: "Command execution duration in seconds.",
  labelNames: ["command", "module", "status"] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

export const gatewayGuilds = new Gauge({
  name: "lumi_guilds_total",
  help: "Cached guilds on this cluster.",
  registers: [registry],
});

export const gatewayLatencySeconds = new Gauge({
  name: "lumi_gateway_latency_seconds",
  help: "Discord WebSocket gateway ping in seconds.",
  registers: [registry],
});

export const shardsTotal = new Gauge({
  name: "lumi_shards_total",
  help: "Shards assigned to this cluster.",
  registers: [registry],
});

export const shardsOnline = new Gauge({
  name: "lumi_shards_online",
  help: "Shards currently ready on this cluster.",
  registers: [registry],
});

export const modulesLoaded = new Gauge({
  name: "lumi_modules_loaded",
  help: "Loaded modules in this process.",
  registers: [registry],
});

export const schedulerJobsRunning = new Gauge({
  name: "lumi_scheduler_jobs_running",
  help: "Currently running scheduler jobs.",
  registers: [registry],
});

export const economyTransactions = new Counter({
  name: "lumi_economy_transactions_total",
  help: "Economy transactions applied.",
  labelNames: ["type"] as const,
  registers: [registry],
});

export const httpRequests = new Counter({
  name: "lumi_http_requests_total",
  help: "HTTP requests handled by the internal RPC server.",
  labelNames: ["method", "route", "status"] as const,
  registers: [registry],
});

export const httpRequestDuration = new Histogram({
  name: "lumi_http_request_duration_seconds",
  help: "HTTP request duration for the internal RPC server.",
  labelNames: ["method", "route", "status"] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registry],
});

export interface CacheMetrics {
  recordL1Hit(namespace: string): void;
  recordL2Hit(namespace: string): void;
  recordMiss(namespace: string): void;
  recordWrite(namespace: string): void;
  recordEviction(namespace: string): void;
  recordInvalidation(namespace: string): void;
  recordFillDuration(namespace: string, durationMs: number): void;
  recordStaleWrite(namespace: string): void;
}

export const prometheusCacheMetrics: CacheMetrics = {
  recordL1Hit: (namespace) => void cacheL1Hits.inc({ cache: namespace }),
  recordL2Hit: (namespace) => void cacheL2Hits.inc({ cache: namespace }),
  recordMiss: (namespace) => void cacheMisses.inc({ cache: namespace }),
  recordWrite: (namespace) => void cacheWrites.inc({ cache: namespace }),
  recordEviction: (namespace) => void cacheEvictions.inc({ cache: namespace }),
  recordInvalidation: (namespace) =>
    void cacheInvalidations.inc({ cache: namespace }),
  recordFillDuration: (namespace, durationMs) =>
    cacheFillDuration.observe({ cache: namespace }, durationMs / 1000),
  recordStaleWrite: (namespace) =>
    void cacheStaleWrites.inc({ cache: namespace }),
};

export async function readCounterTotal(counter: {
  get(): Promise<{ values: ReadonlyArray<{ value: number }> }>;
}): Promise<number> {
  const snapshot = await counter.get();
  return snapshot.values.reduce((total, entry) => total + entry.value, 0);
}
