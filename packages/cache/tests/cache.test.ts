import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cache } from "../src/cache.js";

const createMockRedis = () => ({
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  mget: vi.fn(),
  pipeline: vi.fn(() => ({
    get: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    del: vi.fn().mockReturnThis(),
    exec: vi.fn().mockResolvedValue([]),
  })),
});

const createMockInvalidationBus = () => {
  const listeners = new Map<string, Set<(keys: string[]) => void>>();

  return {
    subscribe: vi.fn(
      (namespace: string, listener: (keys: string[]) => void) => {
        if (!listeners.has(namespace)) listeners.set(namespace, new Set());
        listeners.get(namespace)!.add(listener);
        return () => listeners.get(namespace)!.delete(listener);
      },
    ),
    invalidate: vi.fn(async (namespace: string, keys: string[]) => {
      const ls = listeners.get(namespace) || listeners.get("");
      ls?.forEach((fn) => {
        fn(keys);
      });
    }),
    onResync: vi.fn().mockResolvedValue(undefined),
  };
};

describe("Cache", () => {
  let cache: Cache<any>;
  let mockRedis: ReturnType<typeof createMockRedis>;
  let mockInvalidation: ReturnType<typeof createMockInvalidationBus>;

  beforeEach(() => {
    mockRedis = createMockRedis();
    mockInvalidation = createMockInvalidationBus();

    mockRedis.get.mockResolvedValue(null);
    mockRedis.set.mockResolvedValue("OK");
    mockRedis.del.mockResolvedValue(1);
    mockRedis.mget.mockResolvedValue([null, null]);

    cache = new Cache({
      redis: mockRedis,
      invalidation: mockInvalidation,
      defaultTtlMs: 60_000,
      defaultNegativeTtlMs: 15_000,
      l1MaxSize: 100,
    });
  });

  afterEach(() => {
    (cache as any).l1.clear();
    (cache as any).flights.clear();
  });

  it("should construct without errors", () => {
    expect(cache).toBeInstanceOf(Cache);
  });

  it("should create namespaced cache", async () => {
    const nsCache = cache.namespace("sub");
    await nsCache.set("key1", { value: "namespaced" }, 60_000);
    expect(mockRedis.set).toHaveBeenCalled();
  });

  it("should call Redis set with PX and TTL", async () => {
    await cache.set("key1", { value: "hello" }, 60_000);
    expect(mockRedis.set).toHaveBeenCalled();
    const call = mockRedis.set.mock.calls[0];
    expect(call[2]).toBe("PX");
    expect(call[3]).toBeDefined();
  });

  it("should call Redis del on delete", async () => {
    await cache.set("key1", { value: "hello" }, 60_000);
    await cache.delete("key1");
    expect(mockRedis.del).toHaveBeenCalled();
  });

  it("should handle Date objects in values", async () => {
    const date = new Date("2024-01-15T12:00:00Z");
    await cache.set("key1", { date }, 60_000);
    expect(mockRedis.set).toHaveBeenCalled();
  });

  it("should handle BigInt objects in values", async () => {
    const bigint = 12345678901234567890n;
    await cache.set("key1", { bigint }, 60_000);
    expect(mockRedis.set).toHaveBeenCalled();
  });

  it("should invalidate on set and apply ±10% L2 TTL jitter", async () => {
    await cache.set("key1", { value: "hello" }, 10_000);
    expect(mockInvalidation.invalidate).toHaveBeenCalledWith("default", [
      "key1",
    ]);
    const ttlArg = mockRedis.set.mock.calls[0]?.[3] as number;
    expect(ttlArg).toBeGreaterThanOrEqual(9_000);
    expect(ttlArg).toBeLessThanOrEqual(11_000);
  });

  it("should fail open to loader when Redis errors and trip circuit breaker", async () => {
    mockRedis.get.mockRejectedValue(new Error("ECONNREFUSED"));
    mockRedis.set.mockRejectedValue(new Error("ECONNREFUSED"));

    for (let i = 0; i < 5; i++) {
      const val = await cache.getOrLoad(`k-${i}`, 10_000, async () => ({
        ok: i,
      }));
      expect(val).toEqual({ ok: i });
    }

    const callsBeforeOpen = mockRedis.get.mock.calls.length;
    const valWhileOpen = await cache.get("missing-while-open");
    expect(valWhileOpen).toBeNull();
    expect(mockRedis.get.mock.calls.length).toBe(callsBeforeOpen);
  });

  it("should not populate L1 in get when invalidated during in-flight Redis read", async () => {
    let resolveGet!: (v: string | null) => void;
    mockRedis.get.mockImplementationOnce(
      () =>
        new Promise<string | null>((res) => {
          resolveGet = res;
        }),
    );

    const pending = cache.get("race-key");
    await cache.delete("race-key");
    resolveGet(JSON.stringify([{ value: 1 }, { value: "stale" }]));
    // Use devalue-encoded value or simply check L1 remains empty after invalidation
    await pending.catch(() => undefined);
    expect((cache as any).l1.has("race-key")).toBe(false);
  });
});
