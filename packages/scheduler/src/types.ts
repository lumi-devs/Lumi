/** A cron job registered with the in-process scheduler. */
export interface ScheduledCronJob {
  readonly name: string;
  readonly cron: string;
  readonly handler: () => Promise<void>;
  readonly timezone?: string;
  readonly lockTtlMs?: number;
}

/** A persisted one-off job as stored by the durable job store. */
export interface PersistentJobRecord {
  readonly id: string;
  readonly name: string;
  readonly guildId: string | null;
  readonly runAt: Date;
  readonly payload: unknown;
  /** Attempts including the current claim. */
  readonly attempts: number;
  /** Opaque lease token; every write made by a worker must present it. */
  readonly lockToken: string;
}

export interface NewPersistentJob {
  readonly name: string;
  readonly guildId?: string | null;
  readonly runAt: Date;
  readonly payload?: unknown;
}

export interface ClaimJobsInput {
  readonly now: Date;
  readonly limit: number;
  readonly leaseMs: number;
  readonly workerId: string;
}

export interface RetryJobInput {
  readonly runAt: Date;
  readonly lastError: string | null;
  readonly payload?: unknown;
}

/**
 * Durable job storage. Claims must be atomic across processes: a job that is
 * returned by `claimDue` is leased to exactly one caller until `lockedUntil`.
 */
export interface ScheduledJobStore {
  enqueue(input: NewPersistentJob): Promise<PersistentJobRecord>;
  claimDue(input: ClaimJobsInput): Promise<PersistentJobRecord[]>;
  complete(id: string, lockToken: string): Promise<void>;
  retry(id: string, lockToken: string, input: RetryJobInput): Promise<void>;
  fail(id: string, lockToken: string, lastError: string): Promise<void>;
  reschedule(
    id: string,
    input: { runAt: Date; payload?: unknown },
  ): Promise<boolean>;
  cancel(id: string): Promise<boolean>;
}

export interface PersistentJobContext<T = unknown> {
  readonly id: string;
  readonly name: string;
  readonly guildId: string | null;
  readonly payload: T;
  /** One-based attempt number for this run. */
  readonly attempt: number;
  readonly runAt: Date;
}

/**
 * Handler result protocol (the returned object is read when present; a
 * handler that returns nothing completes the job):
 *
 * - `{ finished: true }` (or no value) completes and deletes the job.
 * - `{ delay }` reschedules the job after `delay` milliseconds. `update`
 *   replaces the stored payload.
 * - `{ update }` reschedules immediately with the new payload.
 * - `{ ignore: true }` releases the lease and retries after the standard
 *   exponential backoff without recording an error.
 */
export interface PersistentJobResult {
  readonly finished?: boolean;
  readonly delay?: number;
  readonly update?: unknown;
  readonly ignore?: boolean;
}

export type PersistentJobHandler<T = unknown> = (
  job: PersistentJobContext<T>,
) =>
  | void
  | PersistentJobResult
  | Promise<void>
  | Promise<PersistentJobResult>;
