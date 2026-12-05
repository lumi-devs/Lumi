import { describe, expect, it } from "vitest";
import {
  claimCooldown,
  tryKeyLock,
  withCoalescedKeyLock,
  withKeyLock,
  withTryKeyLock,
} from "../src/lock.js";
import type { ModuleServices } from "../src/types.js";

type LockCache = ModuleServices["helpers"]["cache"];

function services(
  distributed: boolean,
  takeLock: LockCache["takeLock"] = async () => null,
): ModuleServices {
  return {
    helpers: { cache: { distributed, takeLock } },
  } as unknown as ModuleServices;
}

describe("withKeyLock", () => {
  it("serializes local work for the same key", async () => {
    const local = services(false);
    const order: string[] = [];
    const { promise: gate, resolve: releaseFirst } =
      Promise.withResolvers<void>();

    const first = withKeyLock(local, "k", async () => {
      order.push("first:start");
      await gate;
      order.push("first:end");
    });
    const second = withKeyLock(local, "k", async () => {
      order.push("second");
    });

    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  it("does not let a failed task stall the local chain", async () => {
    const local = services(false);
    const failed = withKeyLock(local, "k", async () => {
      throw new Error("boom");
    });
    const next = withKeyLock(local, "k", async () => "ok");

    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });

  it("retries distributed acquisition until a release is granted", async () => {
    let attempts = 0;
    let released = false;
    const distributed = services(true, async () => {
      attempts += 1;
      if (attempts < 3) return null;
      return async () => {
        released = true;
      };
    });

    await expect(
      withKeyLock(distributed, "k", async () => "done", { pollMs: 1 }),
    ).resolves.toBe("done");
    expect(attempts).toBe(3);
    expect(released).toBe(true);
  });
});

describe("tryKeyLock", () => {
  it("returns a local release that frees the key", async () => {
    const local = services(false);
    const release = await tryKeyLock(local, "k", 1_000);
    expect(release).not.toBeNull();
    await release?.();

    await expect(withKeyLock(local, "k", async () => "after")).resolves.toBe(
      "after",
    );
  });

  it("returns null on a single failed distributed attempt", async () => {
    let attempts = 0;
    const distributed = services(true, async () => {
      attempts += 1;
      return null;
    });

    await expect(tryKeyLock(distributed, "k", 1_000)).resolves.toBeNull();
    expect(attempts).toBe(1);
  });
});

describe("withTryKeyLock", () => {
  it("runs fn and releases lock even when fn throws", async () => {
    let released = false;
    const distributed = services(true, async () => async () => {
      released = true;
    });

    const ok = await withTryKeyLock(
      distributed,
      "try-ok",
      1_000,
      async () => 42,
    );
    expect(ok).toEqual({ acquired: true, result: 42 });
    expect(released).toBe(true);

    released = false;
    await expect(
      withTryKeyLock(distributed, "try-err", 1_000, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(released).toBe(true);
  });

  it("returns { acquired: false } when lock is already held", async () => {
    const distributed = services(true, async () => null);
    const res = await withTryKeyLock(
      distributed,
      "try-busy",
      1_000,
      async () => {
        throw new Error("should not run");
      },
    );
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
    const distributed = services(true, async () => {
      locksTaken += 1;
      return async () => {
        locksReleased += 1;
      };
    });

    const res = await withCoalescedKeyLock(
      "coal-dist",
      10,
      async (n) => n * 2,
      distributed,
      2_000,
    );
    expect(res).toBe(20);
    expect(locksTaken).toBe(1);
    expect(locksReleased).toBe(1);
  });
});

describe("claimCooldown", () => {
  it("uses distributed setNx/getString when distributed cache is enabled", async () => {
    const store = new Map<string, string>();
    const distributed = {
      helpers: {
        cache: {
          distributed: true,
          setNx: async (k: string, v: string) => {
            if (store.has(k)) return false;
            store.set(k, v);
            return true;
          },
          getString: async (k: string) => store.get(k) ?? null,
        },
      },
    } as unknown as ModuleServices;

    const first = await claimCooldown(distributed, "cd:dist:1", 5_000);
    expect(first.ok).toBe(true);
    expect(first.remainingMs).toBe(0);
    expect(first.expiresAt).toBeGreaterThan(Date.now());

    const second = await claimCooldown(distributed, "cd:dist:1", 5_000);
    expect(second.ok).toBe(false);
    expect(second.remainingMs).toBeGreaterThan(0);
    expect(second.expiresAt).toBe(first.expiresAt);
  });

  it("falls back to bounded local cooldowns when not distributed", async () => {
    const local = services(false);
    const first = await claimCooldown(local, "cd:local:1", 40);
    expect(first.ok).toBe(true);

    const blocked = await claimCooldown(local, "cd:local:1", 40);
    expect(blocked.ok).toBe(false);
    expect(blocked.remainingMs).toBeGreaterThan(0);

    await new Promise((r) => setTimeout(r, 50));
    const afterExpiry = await claimCooldown(local, "cd:local:1", 40);
    expect(afterExpiry.ok).toBe(true);
  });
});
