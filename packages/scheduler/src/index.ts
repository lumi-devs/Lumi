import { randomUUID } from "node:crypto";
import { matchesCron, parseCron } from "@lumi/cron";
import { logger } from "@lumi/observability";
import { DistributedLock, type Redis } from "@lumi/redis";
import type {
  ClaimJobsInput,
  NewPersistentJob,
  PersistentJobContext,
  PersistentJobHandler,
  PersistentJobRecord,
  PersistentJobResult,
  ScheduledCronJob,
  ScheduledJobStore,
} from "./types.js";

export type {
  ClaimJobsInput,
  NewPersistentJob,
  PersistentJobContext,
  PersistentJobHandler,
  PersistentJobRecord,
  PersistentJobResult,
  RetryJobInput,
  ScheduledCronJob,
  ScheduledJobStore,
} from "./types.js";

const TickMs = 60_000;
const StopTimeoutMs = 5_000;

function minuteKey(date: Date): number {
  return Math.floor(date.getTime() / TickMs);
}

export function resolveClusterId(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.CLUSTER_ID ?? env.LUMI_CLUSTER_ID ?? "0";
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export interface SchedulerOptions {
  /** Durable store for one-off jobs. Cron jobs work without it. */
  readonly store?: ScheduledJobStore;
  /** How often due persistent jobs are claimed. */
  readonly tickMs?: number;
  /** Maximum jobs leased per tick; keeps catch-up from stampeding. */
  readonly batchSize?: number;
  /** Maximum handlers running concurrently inside one batch. */
  readonly concurrency?: number;
  /** Lease duration for a claimed job. */
  readonly leaseMs?: number;
  /** Total attempts before a job is marked failed. */
  readonly maxAttempts?: number;
  /** First retry delay; doubles per attempt. */
  readonly retryBaseMs?: number;
  /** Upper bound for the exponential retry delay. */
  readonly retryMaxMs?: number;
  /** Clock injection for deterministic tests. */
  readonly now?: () => number;
  /** Claim overdue jobs immediately on start. Defaults to true. */
  readonly runOnStart?: boolean;
}

interface ResolvedSchedulerOptions {
  readonly tickMs: number;
  readonly batchSize: number;
  readonly concurrency: number;
  readonly leaseMs: number;
  readonly maxAttempts: number;
  readonly retryBaseMs: number;
  readonly retryMaxMs: number;
  readonly now: () => number;
  readonly runOnStart: boolean;
}

function resolveOptions(options: SchedulerOptions): ResolvedSchedulerOptions {
  return {
    tickMs: Math.max(100, options.tickMs ?? 1_000),
    batchSize: Math.max(1, options.batchSize ?? 25),
    concurrency: Math.max(1, options.concurrency ?? 5),
    leaseMs: Math.max(1_000, options.leaseMs ?? 60_000),
    maxAttempts: Math.max(1, options.maxAttempts ?? 5),
    retryBaseMs: Math.max(1, options.retryBaseMs ?? 1_000),
    retryMaxMs: Math.max(1, options.retryMaxMs ?? 300_000),
    now: options.now ?? Date.now,
    runOnStart: options.runOnStart !== false,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (true) {
        const index = next++;
        if (index >= items.length) return;
        await run(items[index]!);
      }
    },
  );
  await Promise.all(workers);
}

/**
 * Runs cron jobs on every replica (cluster-scoped locks keep a single replica
 * from running the same tick twice) and leases durable one-off jobs so exactly
 * one replica runs each job.
 */
export class DistributedScheduler {
  private readonly redis: Redis;
  private readonly clusterId: number;
  private readonly options: ResolvedSchedulerOptions;
  private readonly store: ScheduledJobStore | undefined;
  private readonly workerId: string;
  private readonly cronJobs = new Map<string, ScheduledCronJob>();
  private readonly handlers = new Map<string, PersistentJobHandler>();
  private readonly lastRunMinute = new Map<string, number>();
  private readonly cronRunning = new Set<string>();
  private readonly inFlight = new Set<Promise<void>>();
  private tickTimer: NodeJS.Timeout | null = null;
  private alignTimer: NodeJS.Timeout | null = null;
  private persistentTimer: NodeJS.Timeout | null = null;
  private persistentRunning = false;
  private started = false;

  constructor(
    redis: Redis,
    clusterId = 0,
    options: SchedulerOptions = {},
  ) {
    this.redis = redis;
    this.clusterId = clusterId;
    this.options = resolveOptions(options);
    this.store = options.store;
    this.workerId = `${clusterId}:${process.pid}:${randomUUID()}`;
  }

  scopedName(name: string): string {
    return `${this.clusterId}:${name}`;
  }

  jobNames(): string[] {
    return Array.from(this.cronJobs.keys());
  }

  handlerNames(): string[] {
    return Array.from(this.handlers.keys());
  }

  status(): {
    started: boolean;
    jobs: number;
    handlers: number;
    running: number;
    persistentRunning: boolean;
  } {
    return {
      started: this.started,
      jobs: this.cronJobs.size,
      handlers: this.handlers.size,
      running: this.cronRunning.size,
      persistentRunning: this.persistentRunning,
    };
  }

  lockKey(name: string): string {
    return `scheduler:${this.scopedName(name)}`;
  }

  register(job: ScheduledCronJob): void;
  register<T>(name: string, handler: PersistentJobHandler<T>): void;
  register<T>(
    jobOrName: ScheduledCronJob | string,
    handler?: PersistentJobHandler<T>,
  ): void {
    if (typeof jobOrName === "string") {
      if (typeof handler !== "function") {
        throw new TypeError(
          `Persistent job "${jobOrName}" requires a handler function.`,
        );
      }
      this.registerHandler(jobOrName, handler);
      return;
    }
    this.registerCron(jobOrName);
  }

  registerHandler<T>(name: string, handler: PersistentJobHandler<T>): void {
    if (!name) throw new Error("Persistent job names cannot be empty.");
    if (this.handlers.has(name)) {
      throw new Error(`Persistent job "${name}" is already registered.`);
    }
    this.handlers.set(name, handler as PersistentJobHandler);
  }

  unregisterHandler(name: string): boolean {
    return this.handlers.delete(name);
  }

  unregister(name: string): void {
    const scoped = this.scopedName(name);
    this.cronJobs.delete(scoped);
    this.lastRunMinute.delete(scoped);
    this.cronRunning.delete(scoped);
  }

  async scheduleIn(
    name: string,
    delayMs: number,
    payload?: unknown,
    options: { guildId?: string | null } = {},
  ): Promise<PersistentJobRecord> {
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new RangeError(
        `scheduleIn delay must be a finite non-negative number, got ${delayMs}`,
      );
    }
    return this.scheduleAt(
      name,
      new Date(this.options.now() + delayMs),
      payload,
      options,
    );
  }

  async scheduleAt(
    name: string,
    runAt: Date,
    payload?: unknown,
    options: { guildId?: string | null } = {},
  ): Promise<PersistentJobRecord> {
    if (!name) throw new Error("Persistent job names cannot be empty.");
    if (Number.isNaN(runAt.getTime())) {
      throw new RangeError("Persistent job runAt must be a valid date.");
    }
    const job: NewPersistentJob = {
      name,
      guildId: options.guildId ?? null,
      runAt,
      payload,
    };
    return this.requireStore().enqueue(job);
  }

  cancel(id: string): Promise<boolean> {
    return this.requireStore().cancel(id);
  }

  reschedule(
    id: string,
    runAt: Date,
    payload?: unknown,
  ): Promise<boolean> {
    if (Number.isNaN(runAt.getTime())) {
      throw new RangeError("Persistent job runAt must be a valid date.");
    }
    return this.requireStore().reschedule(id, { runAt, payload });
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    const now = this.options.now();
    const delay = TickMs - (now % TickMs);
    this.alignTimer = setTimeout(() => {
      this.alignTimer = null;
      if (!this.started) return;
      void this.tick();
      this.tickTimer = setInterval(() => void this.tick(), TickMs);
      this.tickTimer.unref();
    }, delay);
    this.alignTimer.unref();

    if (this.store) {
      if (this.options.runOnStart) void this.tickPersistent();
      this.persistentTimer = setInterval(
        () => void this.tickPersistent(),
        this.options.tickMs,
      );
      this.persistentTimer.unref();
    }
  }

  async stop(timeoutMs = StopTimeoutMs): Promise<void> {
    this.started = false;
    if (this.alignTimer) clearTimeout(this.alignTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.persistentTimer) clearInterval(this.persistentTimer);
    this.alignTimer = null;
    this.tickTimer = null;
    this.persistentTimer = null;
    this.lastRunMinute.clear();

    if (this.inFlight.size > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled(this.inFlight),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
  }

  private registerCron(job: ScheduledCronJob): void {
    try {
      parseCron(job.cron);
    } catch (error) {
      logger.error(
        `Scheduler job "${job.name}" has an invalid cron expression`,
        {
          cron: job.cron,
          error,
        },
      );
      return;
    }

    const scoped = this.scopedName(job.name);
    this.cronJobs.set(scoped, { ...job, name: scoped });
  }

  private requireStore(): ScheduledJobStore {
    if (!this.store) {
      throw new Error(
        "Persistent jobs require a scheduler store; no store was configured.",
      );
    }
    return this.store;
  }

  private track(task: Promise<void>): void {
    this.inFlight.add(task);
    void task.then(
      () => this.inFlight.delete(task),
      () => this.inFlight.delete(task),
    );
  }

  private async tick(): Promise<void> {
    if (!this.started) return;
    const now = new Date(this.options.now());
    const key = minuteKey(now);

    const due: ScheduledCronJob[] = [];
    for (const job of this.cronJobs.values()) {
      if (this.lastRunMinute.get(job.name) === key) continue;
      if (!matches(job, now)) continue;
      due.push(job);
    }

    for (const job of due) this.lastRunMinute.set(job.name, key);

    await Promise.all(due.map((job) => this.runCron(job)));
  }

  private runCron(job: ScheduledCronJob): Promise<void> {
    if (!this.started || !this.cronJobs.has(job.name)) return Promise.resolve();
    if (this.cronRunning.has(job.name)) return Promise.resolve();

    this.cronRunning.add(job.name);
    const task = (async () => {
      try {
        const lock = new DistributedLock(this.redis, this.lockKey(job.name), {
          ttlMs: job.lockTtlMs ?? 60_000,
          maxRetries: 1,
        });
        const acquired = await lock.acquire();
        if (!acquired) return;
        try {
          if (!this.started || !this.cronJobs.has(job.name)) return;
          await job.handler();
        } finally {
          await lock.release();
        }
      } catch (error) {
        logger.error(`Job ${job.name} failed:`, error);
      } finally {
        this.cronRunning.delete(job.name);
      }
    })();

    this.track(task);
    return task;
  }

  private async tickPersistent(): Promise<void> {
    if (!this.started || !this.store || this.persistentRunning) return;
    this.persistentRunning = true;
    try {
      const claim: ClaimJobsInput = {
        now: new Date(this.options.now()),
        limit: this.options.batchSize,
        leaseMs: this.options.leaseMs,
        workerId: this.workerId,
      };
      const jobs = await this.store.claimDue(claim);
      await runWithConcurrency(jobs, this.options.concurrency, (job) =>
        this.runPersistent(job).catch((error) => {
          logger.error("Persistent job execution failed", {
            jobId: job.id,
            name: job.name,
            error,
          });
        }),
      );
    } catch (error) {
      logger.error("Scheduler persistent tick failed", { error });
    } finally {
      this.persistentRunning = false;
    }
  }

  private runPersistent(job: PersistentJobRecord): Promise<void> {
    if (!this.started) return Promise.resolve();
    const task = this.executePersistent(job);
    this.track(task);
    return task;
  }

  private async executePersistent(job: PersistentJobRecord): Promise<void> {
    const handler = this.handlers.get(job.name);
    if (!handler) {
      await this.retryOrFail(
        job,
        `No persistent job handler is registered for "${job.name}".`,
      );
      return;
    }

    const context: PersistentJobContext = {
      id: job.id,
      name: job.name,
      guildId: job.guildId,
      payload: job.payload,
      attempt: job.attempts,
      runAt: job.runAt,
    };

    try {
      const result = await handler(context);
      await this.applyResult(job, result);
    } catch (error) {
      await this.retryOrFail(job, errorMessage(error));
    }
  }

  private async applyResult(
    job: PersistentJobRecord,
    result: unknown,
  ): Promise<void> {
    const store = this.requireStore();
    const outcome: PersistentJobResult =
      typeof result === "object" && result !== null ? result : {};
    if (outcome.finished) {
      await store.complete(job.id, job.lockToken);
      return;
    }

    const hasUpdate =
      Object.hasOwn(outcome, "update") && outcome.update !== undefined;
    if (outcome.delay !== undefined || hasUpdate) {
      const delay = outcome.delay ?? 0;
      if (!Number.isFinite(delay) || delay < 0) {
        throw new RangeError(
          `Persistent job "${job.name}" returned an invalid delay: ${delay}`,
        );
      }
      await store.retry(job.id, job.lockToken, {
        runAt: new Date(this.options.now() + delay),
        lastError: null,
        ...(hasUpdate ? { payload: outcome.update } : {}),
      });
      return;
    }

    if (outcome.ignore) {
      if (job.attempts >= this.options.maxAttempts) {
        await store.fail(
          job.id,
          job.lockToken,
          `Job ignored after ${job.attempts} attempts.`,
        );
        return;
      }
      await store.retry(job.id, job.lockToken, {
        runAt: new Date(this.options.now() + this.backoffMs(job.attempts)),
        lastError: null,
      });
      return;
    }

    await store.complete(job.id, job.lockToken);
  }

  private async retryOrFail(
    job: PersistentJobRecord,
    lastError: string,
  ): Promise<void> {
    const store = this.requireStore();
    if (job.attempts >= this.options.maxAttempts) {
      await store.fail(job.id, job.lockToken, lastError);
      logger.error(
        `Persistent job ${job.name} failed permanently after ${job.attempts} attempts`,
        { jobId: job.id, error: lastError },
      );
      return;
    }
    await store.retry(job.id, job.lockToken, {
      runAt: new Date(this.options.now() + this.backoffMs(job.attempts)),
      lastError,
    });
  }

  private backoffMs(attempt: number): number {
    const exponent = Math.max(0, attempt - 1);
    return Math.min(
      this.options.retryMaxMs,
      this.options.retryBaseMs * 2 ** exponent,
    );
  }
}

function matches(job: ScheduledCronJob, at: Date): boolean {
  try {
    return matchesCron(job.cron, at, job.timezone);
  } catch (error) {
    logger.error(`Job ${job.name} cron evaluation failed`, {
      cron: job.cron,
      error,
    });
    return false;
  }
}
