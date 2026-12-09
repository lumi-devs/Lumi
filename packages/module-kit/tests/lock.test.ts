import { describe, expect, it } from "vitest";
import {
  claimCooldown,
  tryKeyLock,
  withCoalescedKeyLock,
  withKeyLock,
  withTryKeyLock,
} from "../src/lock.js";
import type { ModuleServices } from "../src/types.js";

type LockService = ModuleServices["locks"];

function services(
  takeLock: LockService["takeLock"] = async () => null,
): ModuleServices {
  return {
    locks: {
      takeLock,
      setNx: async () => false,
      getString: async () => null,
    },
  } as unknown as ModuleServices;
}

describe("withKeyLock", () => {
  it("retries acquisition until a release is granted", async () => {
    let attempts = 0;
    let released = false;
    const locked = services(async () => {
      attempts += 1;
      if (attempts < 3) return null;
      return async () => {
        released = true;
      };
    });

    await expect(
      withKeyLock(locked, "k", async () => "done", { pollMs: 1 }),
    ).resolves.toBe("done");
    expect(attempts).toBe(3);
    expect(released).toBe(true);
  });

  it("runs the task while holding the lock and releases afterwards", async () => {
    let held = false;
    const locked = services(async () => {
      held = true;
      return async () => {
        held = false;
      };
    });

    await expect(
      withKeyLock(locked, "k", async () => (held ? "held" : "free")),
    ).resolves.toBe("held");
    expect(held).toBe(false);
  });

  it("still releases the lock when the task throws", async () => {
    let released = false;
    const locked = services(async () => async () => {
      released = true;
    });

    await expect(
      withKeyLock(locked, "k", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(released).toBe(true);
  });

  it("throws instead of running unlocked when the deadline expires", async () => {
    const locked = services(async () => null);

    await expect(
      withKeyLock(locked, "k", async () => "unreachable", {
        deadlineMs: 5,
        pollMs: 1,
      }),
    ).rejects.toThrow('Failed to acquire distributed lock for "k" within 5ms');
  });

  it("propagates a failing lock store", async () => {
    const locked = services(async () => {
      throw new Error("redis down");
    });

    await expect(
      withKeyLock(locked, "k", async () => "unreachable", { pollMs: 1 }),
    ).rejects.toThrow("redis down");
  });
});

describe("tryKeyLock", () => {
  it("returns the store release and passes the ttl through", async () => {
    let requestedTtl = 0;
    const locked = services(async (_key, ttlMs) => {
      requestedTtl = ttlMs;
      return async () => undefined;
    });

    const release = await tryKeyLock(locked, "k", 1_000);
    expect(release).not.toBeNull();
    expect(requestedTtl).toBe(1_000);
    await release?.();
  });

  it("returns null when the key is already held", async () => {
    let attempts = 0;
    const locked = services(async () => {
      attempts += 1;
      return null;
    });

    await expect(tryKeyLock(locked, "k", 1_000)).resolves.toBeNull();
    expect(attempts).toBe(1);
  });

  it("propagates a failing lock store", async () => {
    const locked = services(async () => {
      throw new Error("redis down");
    });

    await expect(tryKeyLock(locked, "k", 1_000)).rejects.toThrow("redis down");
  });
});

describe("withTryKeyLock", () => {
  it("runs fn and releases lock even when fn throws", async () => {
    let released = false;
    const locked = services(async () => async () => {
      released = true;
    });

    const ok = await withTryKeyLock(locked, "try-ok", 1_000, async () => 42);
    expect(ok).toEqual({ acquired: true, result: 42 });
    expect(released).toBe(true);

    released = false;
    await expect(
      withTryKeyLock(locked, "try-err", 1_000, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(released).toBe(true);
  });

  it("returns { acquired: false } when lock is already held", async () => {
    const locked = services(async () => null);
    const res = await withTryKeyLock(locked, "try-busy", 1_000, async () => {
      throw new Error("should not run");
    });
    expect(res).toEqual({ acquired: false });
  });
});

describe("withCoalescedKeyLock", () => {
  it("coalesces concurrent calls into a single pending slot where latest input wins", async () => {
    const executed: string[] = [];
    const { promise: gate, resolve: releaseFirst } =
      Promise.withResolvers<void>();

    const fn = async (input: string) => {
      executed.push(input);
      if (input === "first") {
        await gate;
      }
      return `res:${input}`;
    };

    const p1 = withCoalescedKeyLock("coal-1", "first", fn);
    const p2 = withCoalescedKeyLock("coal-1", "second", fn);
    const p3 = withCoalescedKeyLock("coal-1", "third", fn);

    releaseFirst();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toBe("res:first");
    expect(r2).toBe("res:third");
    expect(r3).toBe("res:third");
    expect(executed).toEqual(["first", "third"]);
  });

  it("serializes via withKeyLock when services are provided", async () => {
    let locksTaken = 0;
    let locksReleased = 0;
    const locked = services(async () => {
      locksTaken += 1;
      return async () => {
        locksReleased += 1;
      };
    });

    const res = await withCoalescedKeyLock(
      "coal-dist",
      10,
      async (n) => n * 2,
      locked,
      2_000,
    );
    expect(res).toBe(20);
    expect(locksTaken).toBe(1);
    expect(locksReleased).toBe(1);
  });
});

function cooldownServices() {
  const store = new Map<string, { value: string; expiresAt: number }>();
  const alive = (key: string) => {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      store.delete(key);
      return null;
    }
    return entry;
  };
  const locks: LockService = {
    async takeLock() {
      return null;
    },
    async setNx(key, value, ttlMs) {
      if (alive(key)) return false;
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return true;
    },
    async getString(key) {
      return alive(key)?.value ?? null;
    },
  };
  return { locks, services: { locks } as unknown as ModuleServices };
}

describe("claimCooldown", () => {
  it("claims through the shared lock store and reports the remaining time", async () => {
    const { services: locked } = cooldownServices();

    const first = await claimCooldown(locked, "cd:1", 5_000);
    expect(first.ok).toBe(true);
    expect(first.remainingMs).toBe(0);
    expect(first.expiresAt).toBeGreaterThan(Date.now());

    const second = await claimCooldown(locked, "cd:1", 5_000);
    expect(second.ok).toBe(false);
    expect(second.remainingMs).toBeGreaterThan(0);
    expect(second.expiresAt).toBe(first.expiresAt);
  });

  it("allows a new claim once the previous one expires", async () => {
    const { services: locked } = cooldownServices();
    const first = await claimCooldown(locked, "cd:expire", 20);
    expect(first.ok).toBe(true);

    const blocked = await claimCooldown(locked, "cd:expire", 20);
    expect(blocked.ok).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 30));
    const afterExpiry = await claimCooldown(locked, "cd:expire", 20);
    expect(afterExpiry.ok).toBe(true);
  });

  it("propagates a failing lock store", async () => {
    const locked = {
      locks: {
        async takeLock() {
          return null;
        },
        async setNx() {
          throw new Error("redis down");
        },
        async getString() {
          return null;
        },
      },
    } as unknown as ModuleServices;

    await expect(claimCooldown(locked, "cd:down", 5_000)).rejects.toThrow(
      "redis down",
    );
  });

  it("treats a non-positive ttl as an immediate claim", async () => {
    const { services: locked } = cooldownServices();
    const result = await claimCooldown(locked, "cd:zero", 0);
    expect(result).toEqual({
      ok: true,
      remainingMs: 0,
      expiresAt: expect.any(Number),
    });
  });
});
