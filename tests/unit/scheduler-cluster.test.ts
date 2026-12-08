import { describe, expect, it, vi } from "vitest";
import { DistributedScheduler, resolveClusterId } from "../../packages/scheduler/src/index.ts";

interface FakeRedis {
  set: (key: string, value: string) => Promise<string | null>;
  eval: (script: string, count: number, key: string, token: string) => Promise<number>;
}

function createSharedLockStore() {
  const held = new Map<string, string>();
  const acquiredKeys: string[] = [];

  function create(): FakeRedis {
    return {
      async set(key: string, value: string) {
        if (held.has(key)) return null;
        held.set(key, value);
        acquiredKeys.push(key);
        return "OK";
      },
      async eval(_script: string, _count: number, key: string, token: string) {
        if (held.get(key) !== token) return 0;
        held.delete(key);
        return 1;
      },
    };
  }

  return { create, acquiredKeys };
}

function tick(scheduler: DistributedScheduler): Promise<void> {
  return (
    scheduler as unknown as { tick: () => Promise<void> }
  ).tick();
}

describe("cluster-scoped scheduler jobs", () => {
  it("scopes the registered job name to the cluster id", () => {
    const store = createSharedLockStore();
    const first = new DistributedScheduler(store.create() as never, 0);
    const second = new DistributedScheduler(store.create() as never, 3);

    first.register({ name: "status:rotate", cron: "* * * * *", handler: async () => {} });
    second.register({ name: "status:rotate", cron: "* * * * *", handler: async () => {} });

    expect(first.jobNames()).toEqual(["0:status:rotate"]);
    expect(second.jobNames()).toEqual(["3:status:rotate"]);
  });

  it("scopes the distributed lock to the cluster id", () => {
    const store = createSharedLockStore();
    const first = new DistributedScheduler(store.create() as never, 0);
    const second = new DistributedScheduler(store.create() as never, 3);

    expect(first.lockKey("status:rotate")).not.toBe(second.lockKey("status:rotate"));
    expect(first.lockKey("status:rotate")).toContain("status:rotate");
  });

  it("runs the same job on every cluster with independent locks", async () => {
    const store = createSharedLockStore();
    const firstHandler = vi.fn(async () => {});
    const secondHandler = vi.fn(async () => {});
    const first = new DistributedScheduler(store.create() as never, 0);
    const second = new DistributedScheduler(store.create() as never, 1);

    first.register({ name: "sweep", cron: "* * * * *", handler: firstHandler });
    second.register({ name: "sweep", cron: "* * * * *", handler: secondHandler });
    await first.start();
    await second.start();

    await tick(first);
    await tick(second);

    expect(firstHandler).toHaveBeenCalledTimes(1);
    expect(secondHandler).toHaveBeenCalledTimes(1);
    expect(new Set(store.acquiredKeys).size).toBe(2);

    await first.stop();
    await second.stop();
  });

  it("never runs one job twice on the same cluster", async () => {
    const store = createSharedLockStore();
    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const handler = vi.fn(async () => {
      await gate;
    });
    const first = new DistributedScheduler(store.create() as never, 2);
    const second = new DistributedScheduler(store.create() as never, 2);

    first.register({ name: "sweep", cron: "* * * * *", handler });
    second.register({ name: "sweep", cron: "* * * * *", handler });
    await first.start();
    await second.start();

    const running = tick(first);
    const concurrent = tick(second);
    openGate();
    await Promise.all([running, concurrent]);

    expect(handler).toHaveBeenCalledTimes(1);

    await first.stop();
    await second.stop();
  });

  it("resolves the cluster id from the environment", () => {
    expect(resolveClusterId({} as NodeJS.ProcessEnv)).toBe(0);
    expect(resolveClusterId({ CLUSTER_ID: "4" } as NodeJS.ProcessEnv)).toBe(4);
    expect(resolveClusterId({ LUMI_CLUSTER_ID: "7" } as NodeJS.ProcessEnv)).toBe(7);
    expect(resolveClusterId({ CLUSTER_ID: "nope" } as NodeJS.ProcessEnv)).toBe(0);
  });
});
