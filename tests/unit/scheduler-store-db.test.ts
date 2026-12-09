import {
  createSchedulerStore,
  getPrismaClient,
  prisma,
} from "@lumi/db";
import { DistributedScheduler } from "@lumi/scheduler";
import { afterAll, describe, expect, it, vi } from "vitest";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl) process.env.DATABASE_URL = databaseUrl;

const run = databaseUrl ? describe : describe.skip;

function tick(scheduler: DistributedScheduler): Promise<void> {
  return (
    scheduler as unknown as { tickPersistent(): Promise<void> }
  ).tickPersistent();
}

run("scheduler store integration", () => {
  afterAll(async () => {
    await prisma.$disconnect().catch(() => undefined);
  });

  it("leases a due job to exactly one of two concurrent managers", async () => {
    const name = `test:scheduler:${crypto.randomUUID()}`;
    const store = createSchedulerStore(getPrismaClient());
    const handler = vi.fn(async () => {});
    const first = new DistributedScheduler({} as never, 0, {
      store,
      runOnStart: false,
      tickMs: 60_000,
      leaseMs: 60_000,
    });
    const second = new DistributedScheduler({} as never, 1, {
      store,
      runOnStart: false,
      tickMs: 60_000,
      leaseMs: 60_000,
    });
    first.registerHandler(name, handler);
    second.registerHandler(name, handler);

    try {
      const job = await store.enqueue({
        name,
        runAt: new Date(Date.now() - 1_000),
        payload: { guildId: "123456789012345678" },
      });
      await first.start();
      await second.start();

      await Promise.all([tick(first), tick(second)]);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(await prisma.scheduledJob.findUnique({ where: { id: job.id } }))
        .toBeNull();
    } finally {
      await first.stop();
      await second.stop();
      await prisma.scheduledJob.deleteMany({ where: { name } });
    }
  });
});
