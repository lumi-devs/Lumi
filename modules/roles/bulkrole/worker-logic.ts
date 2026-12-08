export type BulkRoleJobStatus =
  | "pending"
  | "running"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed";

export const MaxBulkRoleBatchAttempts = 5;

export interface BulkJobProgress {
  readonly status: BulkRoleJobStatus;
  readonly total: number;
  readonly processed: number;
  readonly failed: number;
}

export interface BulkJobCounters {
  readonly total: number;
  readonly targetCursor: number;
  readonly processed: number;
  readonly failed: number;
  readonly attempts: number;
}

export interface BatchOutcome {
  readonly attempted: number;
  readonly succeeded: number;
  readonly failed: number;
}

export function isRunnableJob(status: BulkRoleJobStatus): boolean {
  return status === "pending" || status === "running";
}

export function isTerminalJob(status: BulkRoleJobStatus): boolean {
  return (
    status === "completed" || status === "cancelled" || status === "failed"
  );
}

export function resumeJobStatus(status: BulkRoleJobStatus): BulkRoleJobStatus {
  return status === "paused" ? "pending" : status;
}

export function cancelJobStatus(status: BulkRoleJobStatus): BulkRoleJobStatus {
  return isTerminalJob(status) ? status : "cancelled";
}

export function readTargets(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

export function nextTargetBatch<T>(
  targets: readonly T[],
  cursor: number,
  batchSize: number,
): T[] {
  const size = Math.max(1, Math.floor(batchSize));
  return targets.slice(cursor, cursor + size);
}

export function applyBatchCounters(
  job: BulkJobCounters,
  outcome: BatchOutcome,
): BulkJobCounters {
  return {
    total: job.total,
    targetCursor: Math.min(job.total, job.targetCursor + outcome.attempted),
    processed: Math.min(job.total, job.processed + outcome.succeeded + outcome.failed),
    failed: Math.min(job.total, job.failed + outcome.failed),
    attempts:
      outcome.succeeded === 0 && outcome.failed > 0 ? job.attempts + 1 : 0,
  };
}

export function classifyJobStatus(job: BulkJobCounters): BulkRoleJobStatus {
  if (job.attempts >= MaxBulkRoleBatchAttempts) return "failed";
  if (job.targetCursor < job.total) return "pending";
  if (job.total > 0 && job.failed >= job.total) return "failed";
  return "completed";
}

export function progressPercent(job: BulkJobProgress): number {
  if (job.total <= 0) return 100;
  return Math.min(100, Math.round((job.processed / job.total) * 100));
}

export function progressBar(job: BulkJobProgress, width = 12): string {
  const filled = Math.round((progressPercent(job) / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
}
