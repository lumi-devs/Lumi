export { createLogger, type Logger, logger } from "./logger.js";
export {
  type CacheMetrics,
  cacheEvictions,
  cacheFillDuration,
  cacheInvalidations,
  cacheL1Hits,
  cacheL2Hits,
  cacheMisses,
  cacheStaleWrites,
  cacheWrites,
  commandDurationSeconds,
  commandsExecuted,
  economyTransactions,
  gatewayGuilds,
  gatewayLatencySeconds,
  httpRequestDuration,
  httpRequests,
  modulesLoaded,
  prometheusCacheMetrics,
  readCounterTotal,
  registry,
  schedulerJobsRunning,
  shardsOnline,
  shardsTotal,
} from "./metrics.js";
export {
  type MetricsServer,
  type MetricsServerOptions,
  startMetricsServer,
} from "./server.js";

export interface HealthCheckOutcome {
  readonly healthy: boolean;
  readonly details?: unknown;
}

export interface HealthCheck {
  readonly name: string;
  readonly check: () => Promise<HealthCheckOutcome>;
}

export interface HealthCheckResult extends HealthCheckOutcome {
  readonly name: string;
}

export interface HealthReport {
  readonly healthy: boolean;
  readonly results: readonly HealthCheckResult[];
}

export class HealthMonitor {
  private readonly checks: HealthCheck[] = [];

  register(check: HealthCheck): void {
    this.checks.push(check);
  }

  unregister(name: string): void {
    for (let index = this.checks.length - 1; index >= 0; index--) {
      if (this.checks[index]?.name === name) this.checks.splice(index, 1);
    }
  }

  async runChecks(): Promise<HealthReport> {
    const results = await Promise.all(
      this.checks.map(async (check): Promise<HealthCheckResult> => {
        try {
          const result = await check.check();
          return { name: check.name, ...result };
        } catch (error) {
          return { name: check.name, healthy: false, details: String(error) };
        }
      }),
    );

    const healthy = results.every((result) => result.healthy);
    return { healthy, results };
  }
}

export function createHealthMonitor(): HealthMonitor {
  return new HealthMonitor();
}
