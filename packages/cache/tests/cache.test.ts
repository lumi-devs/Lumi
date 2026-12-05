import * as devalue from "devalue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cache, type NamespacedCache } from "../src/cache.js";

const createMockPipeline = () => ({
  get: vi.fn().mockReturnThis(),
  set: vi.fn().mockReturnThis(),
  del: vi.fn().mockReturnThis(),
  pttl: vi.fn().mockReturnThis(),
  exec: vi.fn().mockResolvedValue([]),
});

const createMockRedis = () => {
  const pipelineInstance = createMockPipeline();
  return {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    mget: vi.fn(),
    pttl: vi.fn().mockResolvedValue(-1),
    scan: vi.fn().mockResolvedValue(["0", []]),
    pipeline: vi.fn(() => pipelineInstance),
    _pipeline: pipelineInstance,
  };
};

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

  it("should batch setMany via pipeline and populate L1", async () => {
    const ns = cache.namespace("users");
    await ns.setMany(
      [
        { key: "u1", value: { name: "Alice" } },
        { key: "u2", value: { name: "Bob" }, ttlMs: 5_000 },
      ],
      20_000,
    );

    expect(mockRedis.pipeline).toHaveBeenCalledTimes(1);
    expect(mockRedis._pipeline.set).toHaveBeenCalledTimes(2);
    expect(mockRedis._pipeline.set.mock.calls[0]?.[0]).toBe("users:u1");
    expect(mockRedis._pipeline.set.mock.calls[1]?.[0]).toBe("users:u2");
    expect(mockRedis._pipeline.exec).toHaveBeenCalledTimes(1);
    expect(mockInvalidation.invalidate).toHaveBeenCalledWith("users", [
      "users:u1",
      "users:u2",
    ]);

    expect(await ns.get("u1")).toEqual({ name: "Alice" });
    expect(await ns.get("u2")).toEqual({ name: "Bob" });
    expect(mockRedis.get).not.toHaveBeenCalled();
  });

  it("should coalesce missing keys in getManyOrLoad and write loaded values", async () => {
    const ns = cache.namespace("profiles");
    await ns.set("p1", { name: "Cached" }, 30_000);
    mockRedis.mget.mockResolvedValueOnce([
      devalue.stringify({ name: "FromL2" }),
      null,
    ]);

    const batchLoader = vi.fn(async (missingKeys: readonly string[]) => {
      expect(missingKeys).toEqual(["p3"]);
      return new Map([["p3", { name: "Loaded" }]]);
    });

    const result = await ns.getManyOrLoad(
      ["p1", "p2", "p3", "p3"],
      15_000,
      batchLoader,
    );

    expect(batchLoader).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      p1: { name: "Cached" },
      p2: { name: "FromL2" },
      p3: { name: "Loaded" },
    });
    expect(mockRedis._pipeline.set).toHaveBeenCalledTimes(1);
    expect(mockRedis._pipeline.set.mock.calls[0]?.[0]).toBe("profiles:p3");
  });

  it("should preserve remaining Redis PTTL when hydrating L1 in get and getMany", async () => {
    const shortCache = new Cache<string>({
      redis: mockRedis,
      invalidation: mockInvalidation,
      defaultTtlMs: 60_000,
      l1MaxTtlMs: 30_000,
    });

    mockRedis.get.mockResolvedValueOnce(devalue.stringify("short-lived"));
    mockRedis.pttl.mockResolvedValueOnce(2_000);

    const before = Date.now();
    const val = await shortCache.get("k-pttl");
    expect(val).toBe("short-lived");

    const l1Entry = (shortCache as any).l1.get("k-pttl");
    expect(l1Entry).toBeDefined();
    expect(l1Entry.expiresAt - before).toBeLessThanOrEqual(2_500);

    mockRedis.mget.mockResolvedValueOnce([
      devalue.stringify("v1"),
      devalue.stringify("v2"),
    ]);
    mockRedis._pipeline.exec.mockResolvedValueOnce([
      [null, 1_500],
      [null, -2],
    ]);

    const many = await shortCache.getMany(["m1", "m2"]);
    expect(many.get("m1")).toBe("v1");
    expect(many.get("m2")).toBe("v2");
    const m1Entry = (shortCache as any).l1.get("m1");
    expect(m1Entry).toBeDefined();
    expect(m1Entry.expiresAt - Date.now()).toBeLessThanOrEqual(1_600);
    // -2 means expired in Redis, so L1 should not be hydrated
    expect((shortCache as any).l1.has("m2")).toBe(false);
  });

  it("should validate and normalize namespace names", () => {
    expect(() => cache.namespace("")).toThrow();
    expect(() => cache.namespace("   ")).toThrow();
    expect(() => cache.namespace(":users")).toThrow();
    expect(() => cache.namespace("users:")).toThrow();
    expect(() => cache.namespace("users::roles")).toThrow();
    expect(() => cache.namespace("users*")).toThrow();
    expect(() => cache.namespace("users?")).toThrow();
    expect(() => cache.namespace("users roles")).toThrow();

    const trimmed = cache.namespace("  valid  ");
    expect(trimmed).toBeDefined();
  });

  it("should support has(key) and namespace-scoped clear()", async () => {
    const nsA = cache.namespace("alpha");
    const nsB = cache.namespace("beta");

    await nsA.set("k1", "v1", 30_000);
    await nsB.set("k1", "v2", 30_000);

    expect(await nsA.has("k1")).toBe(true);
    expect(await nsA.has("missing")).toBe(false);

    mockRedis.scan.mockResolvedValueOnce(["0", ["alpha:k1"]]);
    await nsA.clear();

    expect(mockRedis.scan).toHaveBeenCalledWith(
      "0",
      "MATCH",
      "alpha:*",
      "COUNT",
      100,
    );
    expect(mockRedis.del).toHaveBeenCalledWith("alpha:k1");
    expect((cache as any).l1.has("alpha:k1")).toBe(false);
    expect((cache as any).l1.has("beta:k1")).toBe(true);
    expect(await nsB.has("k1")).toBe(true);
  });

  it("should notify onInvalidate listeners for namespace-scoped keys", async () => {
    const ns = cache.namespace("items");
    const events: (readonly string[])[] = [];
    const unsubscribe = ns.onInvalidate((keys) => {
      events.push(keys);
    });

    await ns.delete("item-1", "item-2");
    expect(events).toEqual([["item-1", "item-2"]]);

    unsubscribe();
    await ns.delete("item-3");
    expect(events).toEqual([["item-1", "item-2"]]);
  });

  it("should reject backslash in namespace names and deduplicate getMany keys", async () => {
    expect(() => cache.namespace("users\\admin")).toThrow();

    mockRedis.mget.mockResolvedValueOnce([devalue.stringify("v1")]);
    const res = await cache.getMany(["dup", "dup"]);
    expect(res.get("dup")).toBe("v1");
    expect(mockRedis.mget).toHaveBeenCalledWith("dup");
  });

  it("should coalesce concurrent getManyOrLoad calls and skip writes on invalidationEpoch change", async () => {
    let resolveLoader!: (val: Record<string, string>) => void;
    const loader1 = vi.fn(
      () =>
        new Promise<Record<string, string>>((res) => {
          resolveLoader = res;
        }),
    );
    const loader2 = vi.fn(async (missing: readonly string[]) => {
      const out: Record<string, string> = {};
      for (const k of missing) out[k] = `from-2:${k}`;
      return out;
    });

    const p1 = cache.getManyOrLoad(["k1", "k2"], 10_000, loader1);
    await new Promise((r) => setTimeout(r, 0));
    const p2 = cache.getManyOrLoad(["k2", "k3"], 10_000, loader2);

    expect(loader1).toHaveBeenCalledWith(["k1", "k2"]);
    await new Promise((r) => setTimeout(r, 0));
    expect(loader2).toHaveBeenCalledWith(["k3"]);

    resolveLoader({ k1: "v1", k2: "v2" });
    expect(await p1).toEqual({ k1: "v1", k2: "v2" });
    expect(await p2).toEqual({ k2: "v2", k3: "from-2:k3" });

    // Now test invalidationEpoch change during batchLoader
    let releaseRace!: (val: Record<string, string>) => void;
    const raceLoader = vi.fn(
      () =>
        new Promise<Record<string, string>>((res) => {
          releaseRace = res;
        }),
    );
    mockRedis._pipeline.exec.mockClear();
    const racePromise = cache.getManyOrLoad(["r1"], 10_000, raceLoader);
    await new Promise((r) => setTimeout(r, 0));

    // Invalidate while batchLoader is in-flight
    await cache.delete("r1");
    releaseRace({ r1: "stale" });

    expect(await racePromise).toEqual({ r1: "stale" });
    expect((cache as any).l1.has("r1")).toBe(false);
    expect(mockRedis._pipeline.exec).not.toHaveBeenCalled();
  });

  it("should skip setL1 in set and setMany if invalidated during redis write", async () => {
    let releaseSet!: (v: string) => void;
    mockRedis.set.mockImplementationOnce(
      () =>
        new Promise((res) => {
          releaseSet = res;
        }),
    );

    const setPromise = cache.set("race-set", "val", 10_000);
    await new Promise((r) => setTimeout(r, 0));
    await cache.delete("race-set");
    releaseSet("OK");
    await setPromise;
    expect((cache as any).l1.has("race-set")).toBe(false);

    let releaseExec!: (v: unknown[]) => void;
    mockRedis._pipeline.exec.mockImplementationOnce(
      () =>
        new Promise((res) => {
          releaseExec = res;
        }),
    );
    const setManyPromise = cache.setMany(
      [{ key: "race-many", value: "v" }],
      10_000,
    );
    await new Promise((r) => setTimeout(r, 0));
    await cache.delete("race-many");
    releaseExec([]);
    await setManyPromise;
    expect((cache as any).l1.has("race-many")).toBe(false);
  });

  it("should use resolveRemainingTtl on L2 hit in runFlight", async () => {
    const shortCache = new Cache<string>({
      redis: mockRedis,
      invalidation: mockInvalidation,
      defaultTtlMs: 60_000,
      l1MaxTtlMs: 60_000,
    });
    mockRedis.get.mockResolvedValueOnce(devalue.stringify("from-l2"));
    mockRedis.pttl.mockResolvedValueOnce(1_200);

    const before = Date.now();
    const loader = vi.fn(async () => "from-loader");
    const val = await shortCache.getOrLoad("flight-pttl", 60_000, loader);

    expect(val).toBe("from-l2");
    expect(loader).not.toHaveBeenCalled();
    const entry = (shortCache as any).l1.get("flight-pttl");
    expect(entry).toBeDefined();
    expect(entry.expiresAt - before).toBeLessThanOrEqual(1_500);
  });

  it("should support per-call <V> generics on NamespacedCache<unknown> without casts", async () => {
    interface UserPrefs {
      theme: "dark" | "light";
      limit: number;
    }

    const unknownCache: NamespacedCache<unknown> = new Cache<unknown>({
      redis: mockRedis,
      invalidation: mockInvalidation,
    }).namespace("prefs");

    await unknownCache.set<UserPrefs>(
      "u1",
      { theme: "dark", limit: 10 },
      30_000,
    );
    const got: UserPrefs | null = await unknownCache.get<UserPrefs>("u1");
    expect(got).toEqual({ theme: "dark", limit: 10 });

    const loaded: UserPrefs | null = await unknownCache.getOrLoad<UserPrefs>(
      "u2",
      30_000,
      async () => ({ theme: "light", limit: 25 }),
    );
    expect(loaded).toEqual({ theme: "light", limit: 25 });

    await unknownCache.setMany<UserPrefs>([
      { key: "u3", value: { theme: "dark", limit: 50 }, ttlMs: 30_000 },
    ]);
    const manyMap: Map<string, UserPrefs | null> =
      await unknownCache.getMany<UserPrefs>(["u1", "u3"]);
    expect(manyMap.get("u1")).toEqual({ theme: "dark", limit: 10 });
    expect(manyMap.get("u3")).toEqual({ theme: "dark", limit: 50 });

    const manyLoaded: Record<string, UserPrefs | null> =
      await unknownCache.getManyOrLoad<UserPrefs>(
        ["u1", "u4"],
        30_000,
        async (missing) => {
          expect(missing).toEqual(["u4"]);
          return { u4: { theme: "light", limit: 99 } };
        },
      );
    expect(manyLoaded.u1).toEqual({ theme: "dark", limit: 10 });
    expect(manyLoaded.u4).toEqual({ theme: "light", limit: 99 });
  });
});
