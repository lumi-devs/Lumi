#!/usr/bin/env bun
/**
 * HTTP load test for a running Lumi deployment.
 *
 * This is deliberately outside the Vitest suite: it needs a live bot (or any
 * HTTP target) and a fixed time budget, so it runs on demand instead of on
 * every pull request.
 *
 *   LOAD_TEST_BASE_URL=http://127.0.0.1:8091 bun run load:test
 *
 * Configuration (all optional except the base URL):
 *   LOAD_TEST_BASE_URL       Target origin, for example http://127.0.0.1:8091.
 *   LOAD_TEST_PATHS          Comma-separated paths. Default: /healthz,/readyz.
 *   LOAD_TEST_DURATION_MS    Measurement window. Default: 30000.
 *   LOAD_TEST_CONCURRENCY    Parallel in-flight requests. Default: 20.
 *   LOAD_TEST_TIMEOUT_MS     Per-request timeout. Default: 5000.
 *   LOAD_TEST_P95_LIMIT_MS   p95 latency budget. Default: 250.
 *   LOAD_TEST_MAX_ERROR_RATE Error-rate budget, 0..1. Default: 0.01.
 *   LOAD_TEST_RESULTS_FILE   Output path. Default: load-test-results.json.
 *
 * The script exits non-zero when the latency or error-rate budget is exceeded,
 * so it can gate a manual workflow run.
 */

interface LoadTestConfig {
  readonly baseUrl: string;
  readonly paths: readonly string[];
  readonly durationMs: number;
  readonly concurrency: number;
  readonly timeoutMs: number;
  readonly p95LimitMs: number;
  readonly maxErrorRate: number;
  readonly resultsFile: string;
}

interface LatencySummary {
  readonly samples: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

interface LoadTestResult {
  readonly startedAt: string;
  readonly baseUrl: string;
  readonly paths: readonly string[];
  readonly durationMs: number;
  readonly concurrency: number;
  readonly requests: number;
  readonly errors: number;
  readonly errorRate: number;
  readonly requestsPerSecond: number;
  readonly latencyMs: LatencySummary;
}

function readNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, received "${raw}".`);
  }
  return value;
}

function readConfig(): LoadTestConfig {
  const baseUrl = process.env.LOAD_TEST_BASE_URL?.trim();
  if (!baseUrl) {
    throw new Error(
      "LOAD_TEST_BASE_URL is required, for example http://127.0.0.1:8091.",
    );
  }

  const paths = (process.env.LOAD_TEST_PATHS ?? "/healthz,/readyz")
    .split(",")
    .map((path) => path.trim())
    .filter((path) => path.length > 0);
  if (paths.length === 0) {
    throw new Error("LOAD_TEST_PATHS must contain at least one path.");
  }

  const maxErrorRate = readNumber("LOAD_TEST_MAX_ERROR_RATE", 0.01);
  if (maxErrorRate > 1) {
    throw new Error("LOAD_TEST_MAX_ERROR_RATE must be between 0 and 1.");
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    paths,
    durationMs: readNumber("LOAD_TEST_DURATION_MS", 30_000),
    concurrency: Math.floor(readNumber("LOAD_TEST_CONCURRENCY", 20)),
    timeoutMs: readNumber("LOAD_TEST_TIMEOUT_MS", 5_000),
    p95LimitMs: readNumber("LOAD_TEST_P95_LIMIT_MS", 250),
    maxErrorRate,
    resultsFile: process.env.LOAD_TEST_RESULTS_FILE ?? "load-test-results.json",
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, index))] ?? 0;
}

function summarise(latencies: readonly number[]): LatencySummary {
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.at(-1) ?? 0,
  };
}

async function runWorker(
  config: LoadTestConfig,
  deadline: number,
  latencies: number[],
  counter: { requests: number; errors: number },
  workerIndex: number,
): Promise<void> {
  let pathIndex = workerIndex;

  while (Date.now() < deadline) {
    const path = config.paths[pathIndex % config.paths.length] ?? "/healthz";
    pathIndex += 1;
    const startedAt = performance.now();
    try {
      const response = await fetch(`${config.baseUrl}${path}`, {
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      await response.arrayBuffer();
      if (!response.ok) {
        counter.errors += 1;
      } else {
        latencies.push(performance.now() - startedAt);
      }
    } catch {
      counter.errors += 1;
    }
    counter.requests += 1;
  }
}

async function main(): Promise<void> {
  const config = readConfig();
  const startedAt = new Date();
  const deadline = Date.now() + config.durationMs;
  const latencies: number[] = [];
  const counter = { requests: 0, errors: 0 };

  await Promise.all(
    Array.from({ length: config.concurrency }, (_, index) =>
      runWorker(config, deadline, latencies, counter, index),
    ),
  );

  const elapsedMs = Math.max(1, Date.now() - startedAt.getTime());
  const result: LoadTestResult = {
    startedAt: startedAt.toISOString(),
    baseUrl: config.baseUrl,
    paths: config.paths,
    durationMs: elapsedMs,
    concurrency: config.concurrency,
    requests: counter.requests,
    errors: counter.errors,
    errorRate: counter.requests === 0 ? 0 : counter.errors / counter.requests,
    requestsPerSecond: (counter.requests / elapsedMs) * 1000,
    latencyMs: summarise(latencies),
  };

  await Bun.write(config.resultsFile, `${JSON.stringify(result, null, 2)}\n`);

  console.log(
    [
      `target       ${result.baseUrl}${result.paths.join(",")}`,
      `duration     ${(elapsedMs / 1000).toFixed(1)}s with ${result.concurrency} workers`,
      `requests     ${result.requests} (${result.requestsPerSecond.toFixed(1)}/s)`,
      `errors       ${result.errors} (${(result.errorRate * 100).toFixed(2)}%)`,
      `latency      p50 ${result.latencyMs.p50.toFixed(1)}ms  p95 ${result.latencyMs.p95.toFixed(1)}ms  p99 ${result.latencyMs.p99.toFixed(1)}ms`,
      `budget       p95 <= ${config.p95LimitMs}ms, error rate <= ${(config.maxErrorRate * 100).toFixed(2)}%`,
      `results      ${config.resultsFile}`,
    ].join("\n"),
  );

  const breaches: string[] = [];
  if (result.latencyMs.p95 > config.p95LimitMs) {
    breaches.push(
      `p95 ${result.latencyMs.p95.toFixed(1)}ms exceeds ${config.p95LimitMs}ms`,
    );
  }
  if (result.errorRate > config.maxErrorRate) {
    breaches.push(
      `error rate ${(result.errorRate * 100).toFixed(2)}% exceeds ${(config.maxErrorRate * 100).toFixed(2)}%`,
    );
  }

  if (breaches.length > 0) {
    console.error(`Load test failed:\n- ${breaches.join("\n- ")}`);
    process.exitCode = 1;
  }
}

await main();
