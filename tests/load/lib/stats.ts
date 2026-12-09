export interface LatencySummary {
  readonly samples: number;
  readonly min: number;
  readonly mean: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

export interface WeightedOperation {
  readonly name: string;
  readonly weight: number;
}

/** Nearest-rank percentile over an already sorted array. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, index))] ?? 0;
}

export function summariseLatency(samples: readonly number[]): LatencySummary {
  if (samples.length === 0) {
    return { samples: 0, min: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  }
  const sorted = [...samples].sort((left, right) => left - right);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    samples: sorted.length,
    min: sorted[0] ?? 0,
    mean: total / sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.at(-1) ?? 0,
  };
}

/**
 * Deterministic weighted pick. `roll` is expected in [0, 1); weights do not
 * need to sum to 100.
 */
export function pickWeighted(
  operations: readonly WeightedOperation[],
  roll: number,
): string {
  const total = operations.reduce((sum, operation) => sum + operation.weight, 0);
  if (operations.length === 0 || total <= 0) {
    throw new Error("pickWeighted requires at least one positive weight.");
  }
  const target = Math.min(Math.max(roll, 0), 0.999_999_999) * total;
  let cumulative = 0;
  for (const operation of operations) {
    cumulative += operation.weight;
    if (target < cumulative) return operation.name;
  }
  return operations[operations.length - 1]!.name;
}

/** Merges per-worker sample pools without re-sorting them prematurely. */
export function mergeSamples(pools: readonly (readonly number[])[]): number[] {
  const merged: number[] = [];
  for (const pool of pools) merged.push(...pool);
  return merged;
}
