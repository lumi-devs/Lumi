import * as devalue from "devalue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cache, type CacheMetrics, type NamespacedCache } from "../src/cache.js";

const createMockRedis = () => ({
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
});

const createMockInvalidationBus = () => {
  const listeners = new Set<(keys: string[]) => void>();

  return {
    subscribe: vi.fn((listener: (keys: string[]) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    invalidate: vi.fn(async (keys: string[]) => {
      for (const listener of [...listeners]) listener(keys);
    }),
    onResync: vi.fn(() => () => undefined),
    listeners,
  };
};

const createMetrics = () => {
  const recordL1Hit = vi.fn();
  const recordL2Hit = vi.fn();
  const recordMiss = vi.fn();
  const metrics: CacheMetrics = {
    recordL1Hit,
    recordL2Hit,
    recordMiss,
    recordWrite: vi.fn(),
    recordEviction: vi.fn(),
    recordInvalidation: vi.fn(),
    recordFillDuration: vi.fn(),
    recordStaleWrite: vi.fn(),
  };
  return { metrics, recordL1Hit, recordL2Hit, recordMiss };
};

describe("Cache", () => {
  let cache: Cache<string>;
  let mockRedis: ReturnType<typeof createMockRedis>;
  let mockInvalidation: ReturnType<typeof createMockInvalidationBus>;

  beforeEach(() => {
    mockRedis = createMockRedis();
    mockInvalidation = createMockInvalidationBus();

    mockRedis.get.mockResolvedValue(null);
    mockRedis.set.mockResolvedValue("OK");
    mockRedis.del.mockResolvedValue(1);

    cache = new Cache<string>({
      redis: mockRedis,
      invalidation: mockInvalidation,
      defaultNegativeTtlMs: 15_000,
      l1TtlMs: 5_000,
      l1MaxSize: 100,
    });
  });

  afterEach(() => {
    cache.close();
    vi.useRealTimers();
  });

  it("constructs and creates namespaced views", async () => {
    const nsCache = cache.namespace("sub");
    await nsCache.set("key1", "namespaced", 60_000);
    expect(mockRedis.set).toHaveBeenCalledWith(
      "sub:key1",
      devalue.stringify("namespaced"),
      "PX",
      expect.any(Number),
    );
  });

  it("writes PX TTLs with ±10% jitter and publishes the qualified key", async () => {
    await cache.set("key1", "hello", 10_000);
    const ttlArg = mockRedis.set.mock.calls[0]?.[3] as number;
    expect(ttlArg).toBeGreaterThanOrEqual(9_000);
    expect(ttlArg).toBeLessThanOrEqual(11_000);
    expect(mockInvalidation.invalidate).toHaveBeenCalledWith(["key1"]);
  });

  it("publishes qualified keys for namespaced writes", async () => {
    await cache.namespace("config").set("g1", "{}", 10_000);
    expect(mockInvalidation.invalidate).toHaveBeenCalledWith(["config:g1"]);
  });

  it("calls Redis del on delete", async () => {
    await cache.set("key1", "hello", 60_000);
    await cache.delete("key1");
    expect(mockRedis.del).toHaveBeenCalledWith("key1");
  });

  it("handles Date and BigInt values", async () => {
    await cache.set("date", new Date("2024-01-15T12:00:00Z") as never, 60_000);
    await cache.set("bigint", 12345678901234567890n as never, 60_000);
    expect(mockRedis.set).toHaveBeenCalledTimes(2);
  });

  it("serves the second lookup from L1 without touching Redis", async () => {
    const loader = vi.fn(async () => "loaded");

    await expect(cache.getOrLoad("k", 10_000, loader)).resolves.toBe("loaded");
    const readsAfterFill = mockRedis.get.mock.calls.length;

    await expect(cache.getOrLoad("k", 10_000, loader)).resolves.toBe("loaded");
    expect(loader).toHaveBeenCalledTimes(1);
    expect(mockRedis.get.mock.calls.length).toBe(readsAfterFill);
  });

  it("fails open to the loader when Redis errors and trips the circuit breaker", async () => {
    mockRedis.get.mockRejectedValue(new Error("ECONNREFUSED"));
    mockRedis.set.mockRejectedValue(new Error("ECONNREFUSED"));

    for (let i = 0; i < 5; i++) {
      await expect(
        cache.getOrLoad(`k-${i}`, 10_000, async () => `v${i}`),
      ).resolves.toBe(`v${i}`);
    }

    const callsBeforeOpen = mockRedis.get.mock.calls.length;
    await expect(
      cache.getOrLoad("k-9", 10_000, async () => null),
    ).resolves.toBeNull();
    expect(mockRedis.get.mock.calls.length).toBe(callsBeforeOpen);
  });

  it("does not populate L1 when the key is invalidated during the Redis read", async () => {
    let resolveGet!: (v: string | null) => void;
    mockRedis.get.mockImplementationOnce(
      () =>
        new Promise<string | null>((res) => {
          resolveGet = res;
        }),
    );

    const pending = cache.getOrLoad("race", 10_000, async () => "stale");
    await cache.delete("race");
    resolveGet(devalue.stringify("from-l2"));
    await expect(pending).resolves.toBe("from-l2");

    await expect(
      cache.getOrLoad("race", 10_000, async () => "fresh"),
    ).resolves.toBe("fresh");
  });

  it("validates and normalizes namespace names", () => {
    expect(() => cache.namespace("")).toThrow();
    expect(() => cache.namespace("   ")).toThrow();
    expect(() => cache.namespace(":users")).toThrow();
    expect(() => cache.namespace("users:")).toThrow();
    expect(() => cache.namespace("users::roles")).toThrow();
    expect(() => cache.namespace("users*")).toThrow();
    expect(() => cache.namespace("users?")).toThrow();
    expect(() => cache.namespace("users roles")).toThrow();
    expect(() => cache.namespace("users\\admin")).toThrow();

    expect(cache.namespace("  valid  ")).toBeDefined();
  });

  it("bounds L1 lifetime by the L1 budget, not the entry TTL", async () => {
    const shortCache = new Cache<string>({
      redis: mockRedis,
      invalidation: mockInvalidation,
      defaultNegativeTtlMs: 15_000,
      l1TtlMs: 2_000,
    });
    mockRedis.get.mockResolvedValueOnce(devalue.stringify("from-l2"));

    await expect(
      shortCache.getOrLoad("k", 60_000, async () => "from-loader"),
    ).resolves.toBe("from-l2");

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 1_000);
    await expect(
      shortCache.getOrLoad("k", 60_000, async () => "from-loader"),
    ).resolves.toBe("from-l2");
    expect(mockRedis.get).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 2_000);
    await expect(
      shortCache.getOrLoad("k", 60_000, async () => "from-loader"),
    ).resolves.toBe("from-loader");
    expect(mockRedis.get).toHaveBeenCalledTimes(2);
    shortCache.close();
  });

  it("records exactly one hit or miss per lookup", async () => {
    const { metrics, recordL1Hit, recordL2Hit, recordMiss } = createMetrics();
    const measured = new Cache<string>({
      redis: mockRedis,
      invalidation: mockInvalidation,
      metrics,
      defaultNegativeTtlMs: 15_000,
      l1TtlMs: 5_000,
    });

    await measured.getOrLoad("miss", 10_000, async () => "loaded");
    expect(recordMiss).toHaveBeenCalledTimes(1);
    expect(recordL1Hit).toHaveBeenCalledTimes(0);
    expect(recordL2Hit).toHaveBeenCalledTimes(0);

    await measured.getOrLoad("miss", 10_000, async () => "loaded");
    expect(recordMiss).toHaveBeenCalledTimes(1);
    expect(recordL1Hit).toHaveBeenCalledTimes(1);

    recordL1Hit.mockClear();
    mockRedis.get.mockResolvedValueOnce(devalue.stringify("from-l2"));
    await measured.getOrLoad("l2", 10_000, async () => "loaded");
    expect(recordL2Hit).toHaveBeenCalledTimes(1);
    expect(recordL1Hit).toHaveBeenCalledTimes(0);
    expect(recordMiss).toHaveBeenCalledTimes(1);
    measured.close();
  });

  it("keeps invalidation per namespace", async () => {
    const alpha = cache.namespace("alpha");
    const beta = cache.namespace("beta");

    await alpha.set("k", "a", 30_000);
    await beta.set("k", "b", 30_000);
    const readsBefore = mockRedis.get.mock.calls.length;

    await alpha.delete("k");

    await expect(
      alpha.getOrLoad("k", 30_000, async () => "alpha-reloaded"),
    ).resolves.toBe("alpha-reloaded");
    expect(mockRedis.get.mock.calls.length).toBe(readsBefore + 1);

    await expect(beta.getOrLoad("k", 30_000, async () => "beta")).resolves.toBe(
      "b",
    );
    expect(mockRedis.get.mock.calls.length).toBe(readsBefore + 1);
  });

  it("keeps an in-flight fill alive when another namespace is written", async () => {
    const alpha = cache.namespace("alpha");
    const beta = cache.namespace("beta");
    let releaseAlpha!: () => void;

    const pending = alpha.getOrLoad("k", 10_000, async () => {
      await new Promise<void>((res) => {
        releaseAlpha = res;
      });
      return "alpha-value";
    });

    await beta.set("k", "beta-value", 30_000);
    releaseAlpha();
    await expect(pending).resolves.toBe("alpha-value");

    const readsBefore = mockRedis.get.mock.calls.length;
    await expect(
      alpha.getOrLoad("k", 10_000, async () => "reloaded"),
    ).resolves.toBe("alpha-value");
    expect(mockRedis.get.mock.calls.length).toBe(readsBefore);
  });

  it("never resurrects a value from a fill invalidated mid-load", async () => {
    let releaseSlow!: () => void;
    const slow = cache.getOrLoad("k", 10_000, async () => {
      await new Promise<void>((res) => {
        releaseSlow = res;
      });
      return "stale-value";
    });

    await cache.delete("k");
    await expect(
      cache.getOrLoad("k", 10_000, async () => "new-value"),
    ).resolves.toBe("new-value");

    releaseSlow();
    await expect(slow).resolves.toBe("stale-value");

    const readsBefore = mockRedis.get.mock.calls.length;
    await expect(
      cache.getOrLoad("k", 10_000, async () => "reloaded"),
    ).resolves.toBe("new-value");
    expect(mockRedis.get.mock.calls.length).toBe(readsBefore);
  });

  it("releases its invalidation subscription on close()", async () => {
    await cache.namespace("closed").set("k", "v", 30_000);
    expect(mockInvalidation.listeners.size).toBe(1);

    cache.close();
    expect(mockInvalidation.listeners.size).toBe(0);
  });

  it("supports per-call <V> generics on NamespacedCache<unknown> without casts", async () => {
    interface UserPrefs {
      theme: "dark" | "light";
      limit: number;
    }

    const unknownCache: NamespacedCache<unknown> = new Cache<unknown>({
      redis: mockRedis,
      invalidation: mockInvalidation,
      defaultNegativeTtlMs: 15_000,
      l1TtlMs: 5_000,
    }).namespace("prefs");

    await unknownCache.set<UserPrefs>("u1", { theme: "dark", limit: 10 }, 30_000);
    const got: UserPrefs | null = await unknownCache.getOrLoad<UserPrefs>(
      "u1",
      30_000,
      async () => null,
    );
    expect(got).toEqual({ theme: "dark", limit: 10 });

    const loaded: UserPrefs | null = await unknownCache.getOrLoad<UserPrefs>(
      "u2",
      30_000,
      async () => ({ theme: "light", limit: 25 }),
    );
    expect(loaded).toEqual({ theme: "light", limit: 25 });
  });
});
