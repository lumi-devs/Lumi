import { matchesCron, parseCron } from "@lumi/cron";
import { logger } from "@lumi/observability";
import { DistributedLock, type Redis } from "@lumi/redis";

export interface ScheduledJob {
  readonly name: string;
  readonly cron: string;
  readonly handler: () => Promise<void>;
  readonly timezone?: string;

  readonly lockTtlMs?: number;
}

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

/**
 * Contract: every replica runs every due job, so jobs cover their own shard set.
 * The job name and the distributed lock are both scoped to the cluster id, which
 * turns the lock into a per-replica re-entrancy guard rather than a global
 * "one replica wins" gate.
 */
export class DistributedScheduler {
  private readonly redis: Redis;
  private readonly clusterId: number;
  private readonly jobs = new Map<string, ScheduledJob>();
  private readonly lastRunMinute = new Map<string, number>();
  private readonly running = new Set<string>();
  private readonly inFlight = new Set<Promise<void>>();
  private tickTimer: NodeJS.Timeout | null = null;
  private alignTimer: NodeJS.Timeout | null = null;
  private started = false;

  constructor(redis: Redis, clusterId = 0) {
    this.redis = redis;
    this.clusterId = clusterId;
  }

  scopedName(name: string): string {
    return `${this.clusterId}:${name}`;
  }

  jobNames(): string[] {
    return Array.from(this.jobs.keys());
  }

  status(): { started: boolean; jobs: number; running: number } {
    return {
      started: this.started,
      jobs: this.jobs.size,
      running: this.running.size,
    };
  }

  lockKey(name: string): string {
    return `scheduler:${this.scopedName(name)}`;
  }

  register(job: ScheduledJob): void {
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
    this.jobs.set(scoped, { ...job, name: scoped });
  }

  unregister(name: string): void {
    const scoped = this.scopedName(name);
    this.jobs.delete(scoped);
    this.lastRunMinute.delete(scoped);
    this.running.delete(scoped);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    const now = Date.now();
    const delay = TickMs - (now % TickMs);
    this.alignTimer = setTimeout(() => {
      this.alignTimer = null;
      if (!this.started) return;
      void this.tick();
      this.tickTimer = setInterval(() => void this.tick(), TickMs);
      this.tickTimer.unref();
    }, delay);
    this.alignTimer.unref();
  }

  async stop(timeoutMs = StopTimeoutMs): Promise<void> {
    this.started = false;
    if (this.alignTimer) clearTimeout(this.alignTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.alignTimer = null;
    this.tickTimer = null;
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

  private async tick(): Promise<void> {
    if (!this.started) return;
    const now = new Date();
    const key = minuteKey(now);

    const due: ScheduledJob[] = [];
    for (const job of this.jobs.values()) {
      if (this.lastRunMinute.get(job.name) === key) continue;
      if (!matches(job, now)) continue;
      due.push(job);
    }

    for (const job of due) this.lastRunMinute.set(job.name, key);

    await Promise.all(due.map((job) => this.runJob(job)));
  }

  private runJob(job: ScheduledJob): Promise<void> {
    if (!this.started || !this.jobs.has(job.name)) return Promise.resolve();
    if (this.running.has(job.name)) return Promise.resolve();

    this.running.add(job.name);
    const task = (async () => {
      try {
        const lock = new DistributedLock(this.redis, this.lockKey(job.name), {
          ttlMs: job.lockTtlMs ?? 60_000,
          maxRetries: 1,
        });
        const acquired = await lock.acquire();
        if (!acquired) return;
        try {
          if (!this.started || !this.jobs.has(job.name)) return;
          await job.handler();
        } finally {
          await lock.release();
        }
      } catch (error) {
        logger.error(`Job ${job.name} failed:`, error);
      } finally {
        this.running.delete(job.name);
      }
    })();

    this.inFlight.add(task);
    void task.finally(() => {
      this.inFlight.delete(task);
    });
    return task;
  }
}

function matches(job: ScheduledJob, at: Date): boolean {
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
