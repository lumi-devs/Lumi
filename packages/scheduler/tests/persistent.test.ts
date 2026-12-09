import { describe, expect, it, vi } from "vitest";
import {
  DistributedScheduler,
  type PersistentJobRecord,
  type ScheduledJobStore,
} from "../src/index.js";

interface StoredJob {
  id: string;
  name: string;
  guildId: string | null;
  runAt: Date;
  payload: unknown;
  status: "pending" | "running" | "failed";
  attempts: number;
  lastError: string | null;
  lockedBy: string | null;
  lockedUntil: Date | null;
}

class MemoryJobStore implements ScheduledJobStore {
  readonly jobs = new Map<string, StoredJob>();
  private nextId = 1;

  async enqueue(input: {
    name: string;
    guildId?: string | null;
    runAt: Date;
    payload?: unknown;
  }): Promise<PersistentJobRecord> {
    const job: StoredJob = {
      id: `job-${this.nextId++}`,
      name: input.name,
      guildId: input.guildId ?? null,
      runAt: input.runAt,
      payload: input.payload ?? {},
      status: "pending",
      attempts: 0,
      lastError: null,
      lockedBy: null,
      lockedUntil: null,
    };
    this.jobs.set(job.id, job);
    return this.record(job);
  }

  async claimDue(input: {
    now: Date;
    limit: number;
    leaseMs: number;
    workerId: string;
  }): Promise<PersistentJobRecord[]> {
    const due = [...this.jobs.values()]
      .filter(
        (job) =>
          job.runAt.getTime() <= input.now.getTime() &&
          (job.status === "pending" ||
            (job.status === "running" &&
              job.lockedUntil !== null &&
              job.lockedUntil.getTime() <= input.now.getTime())),
      )
      .sort((left, right) => left.runAt.getTime() - right.runAt.getTime())
      .slice(0, input.limit);

    return due.map((job) => {
      job.status = "running";
      job.attempts += 1;
      job.lockedBy = `${input.workerId}:${this.nextId++}`;
      job.lockedUntil = new Date(input.now.getTime() + input.leaseMs);
      return this.record(job);
    });
  }

  async complete(id: string, lockToken: string): Promise<void> {
    if (this.jobs.get(id)?.lockedBy === lockToken) this.jobs.delete(id);
  }

  async retry(
    id: string,
    lockToken: string,
    input: { runAt: Date; lastError: string | null; payload?: unknown },
  ): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.lockedBy !== lockToken) return;
    job.status = "pending";
    job.runAt = input.runAt;
    job.lastError = input.lastError;
    job.lockedBy = null;
    job.lockedUntil = null;
    if (input.payload !== undefined) job.payload = input.payload;
  }

  async fail(
    id: string,
    lockToken: string,
    lastError: string,
  ): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.lockedBy !== lockToken) return;
    job.status = "failed";
    job.lastError = lastError;
    job.lockedBy = null;
    job.lockedUntil = null;
  }

  async reschedule(
    id: string,
    input: { runAt: Date; payload?: unknown },
  ): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.status = "pending";
    job.runAt = input.runAt;
    job.attempts = 0;
    job.lastError = null;
    job.lockedBy = null;
    job.lockedUntil = null;
    if (input.payload !== undefined) job.payload = input.payload;
    return true;
  }

  async cancel(id: string): Promise<boolean> {
    return this.jobs.delete(id);
  }

  private record(job: StoredJob): PersistentJobRecord {
    return {
      id: job.id,
      name: job.name,
      guildId: job.guildId,
      runAt: job.runAt,
      payload: job.payload,
      attempts: job.attempts,
      lockToken: job.lockedBy ?? "",
    };
  }
}

function tick(scheduler: DistributedScheduler): Promise<void> {
  return (
    scheduler as unknown as { tickPersistent(): Promise<void> }
  ).tickPersistent();
}

function createScheduler(
  store: ScheduledJobStore,
  clock: { now: number },
  options: {
    batchSize?: number;
    maxAttempts?: number;
    leaseMs?: number;
    concurrency?: number;
  } = {},
): DistributedScheduler {
  return new DistributedScheduler({} as never, 0, {
    store,
    now: () => clock.now,
    runOnStart: false,
    tickMs: 60_000,
    retryBaseMs: 1_000,
    retryMaxMs: 60_000,
    ...options,
  });
}

describe("persistent scheduler jobs", () => {
  it("rejects duplicate handler names", () => {
    const store = new MemoryJobStore();
    const scheduler = createScheduler(store, { now: 0 });
    scheduler.registerHandler("reminder", async () => {});
    expect(() => scheduler.registerHandler("reminder", async () => {})).toThrow(
      /already registered/,
    );
    expect(scheduler.handlerNames()).toEqual(["reminder"]);
  });

  it("runs exactly one copy of a leased job with two managers", async () => {
    const store = new MemoryJobStore();
    const clock = { now: 1_000 };
    await store.enqueue({ name: "reminder", runAt: new Date(clock.now) });

    const handler = vi.fn(async () => {});
    const first = createScheduler(store, clock, { leaseMs: 60_000 });
    const second = createScheduler(store, clock, { leaseMs: 60_000 });
    first.registerHandler("reminder", handler);
    second.registerHandler("reminder", handler);
    await first.start();
    await second.start();

    await Promise.all([tick(first), tick(second)]);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(store.jobs.size).toBe(0);

    await first.stop();
    await second.stop();
  });

  it("lets another manager claim after the lease expires", async () => {
    const store = new MemoryJobStore();
    const clock = { now: 1_000 };
    await store.enqueue({ name: "reminder", runAt: new Date(clock.now) });

    const first = vi.fn(async () => new Promise<void>(() => {}));
    const second = vi.fn(async () => {});
    const managerA = createScheduler(store, clock, { leaseMs: 1_000 });
    const managerB = createScheduler(store, clock, { leaseMs: 1_000 });
    managerA.registerHandler("reminder", first);
    managerB.registerHandler("reminder", second);
    await managerA.start();
    await managerB.start();

    void tick(managerA);
    await tick(managerB);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();

    clock.now += 1_001;
    await tick(managerB);
    expect(second).toHaveBeenCalledTimes(1);

    await managerA.stop(10);
    await managerB.stop();
  });

  it("retries with exponential backoff and then fails after the attempt cap", async () => {
    const store = new MemoryJobStore();
    const clock = { now: 1_000 };
    await store.enqueue({ name: "flaky", runAt: new Date(clock.now) });
    const handler = vi.fn(async () => {
      throw new Error("boom 123456789012345678");
    });
    const scheduler = createScheduler(store, clock, {
      maxAttempts: 3,
      leaseMs: 60_000,
    });
    scheduler.registerHandler("flaky", handler);
    await scheduler.start();

    await tick(scheduler);
    let job = [...store.jobs.values()][0]!;
    expect(job.status).toBe("pending");
    expect(job.attempts).toBe(1);
    expect(job.runAt.getTime()).toBe(clock.now + 1_000);
    expect(job.lastError).toContain("boom");

    clock.now = job.runAt.getTime();
    await tick(scheduler);
    job = [...store.jobs.values()][0]!;
    expect(job.attempts).toBe(2);
    expect(job.runAt.getTime()).toBe(clock.now + 2_000);

    clock.now = job.runAt.getTime();
    await tick(scheduler);
    job = [...store.jobs.values()][0]!;
    expect(job.status).toBe("failed");
    expect(job.attempts).toBe(3);

    await scheduler.stop();
  });

  it("handles the delay, update, ignore, and finished result protocol", async () => {
    const store = new MemoryJobStore();
    const clock = { now: 1_000 };
    await store.enqueue({ name: "protocol", runAt: new Date(clock.now) });
    const results = [
      { delay: 5_000, update: { step: 2 } },
      { ignore: true },
      { finished: true },
    ];
    let call = 0;
    const scheduler = createScheduler(store, clock, { leaseMs: 60_000 });
    scheduler.registerHandler("protocol", async () => results[call++]);
    await scheduler.start();

    await tick(scheduler);
    let job = [...store.jobs.values()][0]!;
    expect(job.payload).toEqual({ step: 2 });
    expect(job.runAt.getTime()).toBe(clock.now + 5_000);

    clock.now = job.runAt.getTime();
    await tick(scheduler);
    job = [...store.jobs.values()][0]!;
    expect(job.status).toBe("pending");
    expect(job.lastError).toBeNull();
    expect(job.runAt.getTime()).toBe(clock.now + 2_000);

    clock.now = job.runAt.getTime();
    await tick(scheduler);
    expect(store.jobs.size).toBe(0);

    await scheduler.stop();
  });

  it("bounds catch-up to the batch size per tick", async () => {
    const store = new MemoryJobStore();
    const clock = { now: 10_000 };
    for (let index = 0; index < 5; index++) {
      await store.enqueue({
        name: "catchup",
        runAt: new Date(clock.now - 5_000 + index),
      });
    }
    const handler = vi.fn(async () => {});
    const scheduler = createScheduler(store, clock, { batchSize: 2 });
    scheduler.registerHandler("catchup", handler);
    await scheduler.start();

    await tick(scheduler);
    expect(handler).toHaveBeenCalledTimes(2);
    await tick(scheduler);
    expect(handler).toHaveBeenCalledTimes(4);
    await tick(scheduler);
    expect(handler).toHaveBeenCalledTimes(5);
    expect(store.jobs.size).toBe(0);

    await scheduler.stop();
  });

  it("cancels and reschedules stored jobs", async () => {
    const store = new MemoryJobStore();
    const clock = { now: 1_000 };
    const scheduler = createScheduler(store, clock);
    const job = await scheduler.scheduleIn("reminder", 1_000, { guildId: "g" });
    expect(job.runAt.getTime()).toBe(2_000);

    expect(
      await scheduler.reschedule(job.id, new Date(9_000), { guildId: "g2" }),
    ).toBe(true);
    const updated = store.jobs.get(job.id)!;
    expect(updated.runAt.getTime()).toBe(9_000);
    expect(updated.payload).toEqual({ guildId: "g2" });

    expect(await scheduler.cancel(job.id)).toBe(true);
    expect(store.jobs.size).toBe(0);
  });

  it("keeps cron registration working alongside persistent jobs", () => {
    const store = new MemoryJobStore();
    const scheduler = createScheduler(store, { now: 0 });
    scheduler.register({ name: "cron", cron: "* * * * *", handler: async () => {} });
    scheduler.register("persistent", async () => {});
    expect(scheduler.jobNames()).toEqual(["0:cron"]);
    expect(scheduler.handlerNames()).toEqual(["persistent"]);
  });
});
