import { randomUUID } from "node:crypto";
import { logger } from "@lumi/observability";
import { RELEASE_LOCK_SCRIPT } from "@lumi/redis";
import type { Redis } from "ioredis";

export interface CacheFacade {
  readonly distributed: boolean;
  get<T>(key: string): Promise<T | null>;
  getMany<T>(keys: readonly string[]): Promise<Map<string, T | null>>;
  getString(key: string): Promise<string | null>;
  set(key: string, value: unknown, ttlMs?: number): Promise<void>;
  setString(key: string, value: string, ttlMs?: number): Promise<void>;
  del(key: string): Promise<void>;
  getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T | null | undefined>,
  ): Promise<T | null>;
  setNx(key: string, value: string, ttlMs: number): Promise<boolean>;
  incr(key: string, ttlMs?: number): Promise<number>;
  incrBy(key: string, amount: number, ttlMs: number): Promise<number>;
  sAdd(key: string, members: string | readonly string[]): Promise<number>;
  sRem(key: string, members: string | readonly string[]): Promise<number>;
  sMembers(key: string): Promise<string[]>;
  sCard(key: string): Promise<number>;
  takeLock(key: string, ttlMs: number): Promise<(() => Promise<void>) | null>;
}

const IncrTtlScript =
  "local val = redis.call('INCRBY', KEYS[1], ARGV[1]); if redis.call('PTTL', KEYS[1]) == -1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end; return val";
interface Flight {
  promise: Promise<unknown>;
}

const BreakerThreshold = 5;
const BreakerCooldownMs = 30_000;

/**
 * Raw Redis JSON facade used by modules and by cross-process coordination
 * (dashboard, worker). Keys are NOT namespaced and values are plain JSON so
 * that external consumers can read them directly.
 *
 * Bot-internal caches should use `@lumi/cache` instead.
 */
export function createCacheFacade(redis: Redis | undefined): CacheFacade {
  const flights = new Map<string, Flight>();
  const generations = new Map<string, number>();
  let breakerFailures = 0;
  let breakerOpenUntil = 0;

  function canUseRedis(): boolean {
    if (!redis) return false;
    return Date.now() >= breakerOpenUntil;
  }

  function recordRedisSuccess(): void {
    breakerFailures = 0;
    breakerOpenUntil = 0;
  }

  function recordRedisFailure(operation: string, error: unknown): void {
    breakerFailures += 1;
    if (breakerFailures >= BreakerThreshold) {
      breakerOpenUntil = Date.now() + BreakerCooldownMs;
    }
    logger.warn("cache facade redis operation failed", {
      operation,
      failures: breakerFailures,
      error,
    });
  }

  async function withBreaker<R>(
    operation: string,
    fn: (client: Redis) => Promise<R>,
    fallback: R,
  ): Promise<R> {
    if (!redis || !canUseRedis()) return fallback;
    try {
      const result = await fn(redis);
      recordRedisSuccess();
      return result;
    } catch (error) {
      recordRedisFailure(operation, error);
      return fallback;
    }
  }

  function invalidateFlight(key: string): void {
    if (flights.has(key)) {
      flights.delete(key);
    }
    if (generations.has(key)) {
      generations.set(key, (generations.get(key) ?? 0) + 1);
    }
  }

  async function getRaw(key: string): Promise<string | null> {
    return withBreaker("get", (client) => client.get(key), null);
  }

  async function incrementBy(
    key: string,
    amount: number,
    ttlMs?: number,
  ): Promise<number> {
    return withBreaker(
      "incrBy",
      async (client) => {
        if (!ttlMs) return client.incrby(key, amount);
        const result = await client.eval(
          IncrTtlScript,
          1,
          key,
          amount,
          Math.max(1, ttlMs),
        );
        return Number(result);
      },
      0,
    );
  }

  async function updateSet(
    op: "sadd" | "srem",
    key: string,
    members: string | readonly string[],
  ): Promise<number> {
    const values = typeof members === "string" ? [members] : [...members];
    if (values.length === 0) return 0;
    return withBreaker(
      op,
      (client) =>
        op === "sadd"
          ? client.sadd(key, ...values)
          : client.srem(key, ...values),
      0,
    );
  }

  const facade: CacheFacade = {
    distributed: Boolean(redis),
    async get<T>(key: string): Promise<T | null> {
      const value = await getRaw(key);
      if (value === null) return null;
      try {
        return JSON.parse(value) as T;
      } catch {
        return null;
      }
    },
    async getMany<T>(keys: readonly string[]): Promise<Map<string, T | null>> {
      const result = new Map<string, T | null>();
      if (keys.length === 0) return result;
      const uniqueKeys = [...new Set(keys)];
      const rawValues = await withBreaker(
        "mget",
        (client) => client.mget(...uniqueKeys),
        null,
      );
      if (!rawValues) {
        for (const key of uniqueKeys) result.set(key, null);
        return result;
      }
      for (let i = 0; i < uniqueKeys.length; i++) {
        const key = uniqueKeys[i]!;
        const raw = rawValues[i];
        if (raw === null || raw === undefined) {
          result.set(key, null);
          continue;
        }
        try {
          result.set(key, JSON.parse(raw) as T);
        } catch {
          result.set(key, null);
        }
      }
      return result;
    },
    async getString(key) {
      return getRaw(key);
    },
    async set(key, value, ttlMs) {
      invalidateFlight(key);
      const payload = JSON.stringify(value);
      await withBreaker(
        "set",
        (client) =>
          ttlMs === undefined
            ? client.set(key, payload)
            : client.set(key, payload, "PX", Math.max(1, ttlMs)),
        undefined,
      );
    },
    async setString(key, value, ttlMs) {
      invalidateFlight(key);
      await withBreaker(
        "setString",
        (client) =>
          ttlMs === undefined
            ? client.set(key, value)
            : client.set(key, value, "PX", Math.max(1, ttlMs)),
        undefined,
      );
    },
    async del(key) {
      invalidateFlight(key);
      await withBreaker("del", (client) => client.del(key), 0);
    },
    async getOrLoad<T>(
      key: string,
      ttlMs: number,
      loader: () => Promise<T | null | undefined>,
    ) {
      const existing = flights.get(key);
      if (existing) return existing.promise as Promise<T | null>;

      const generation = (generations.get(key) ?? 0) + 1;
      generations.set(key, generation);

      const run = (async (): Promise<T | null> => {
        const cached = await facade.get<T>(key);
        if (cached !== null) return cached;

        const loaded = await loader();
        if (loaded === null || loaded === undefined) return null;

        if (generations.get(key) === generation) {
          const payload = JSON.stringify(loaded);
          await withBreaker(
            "getOrLoad.set",
            (client) =>
              client.set(key, payload, "PX", Math.max(1, ttlMs)),
            undefined,
          );
        }
        return loaded;
      })();

      flights.set(key, { promise: run });
      try {
        return await run;
      } finally {
        if (flights.get(key)?.promise === run) flights.delete(key);
        if (generations.get(key) === generation) generations.delete(key);
      }
    },
    async setNx(key, value, ttlMs) {
      return withBreaker(
        "setNx",
        async (client) =>
          (await client.set(key, value, "PX", Math.max(1, ttlMs), "NX")) ===
          "OK",
        false,
      );
    },
    async incr(key, ttlMs) {
      return incrementBy(key, 1, ttlMs);
    },
    async incrBy(key, amount, ttlMs) {
      return incrementBy(key, amount, ttlMs);
    },
    async sAdd(key, members) {
      return updateSet("sadd", key, members);
    },
    async sRem(key, members) {
      return updateSet("srem", key, members);
    },
    async sMembers(key) {
      return withBreaker("smembers", (client) => client.smembers(key), []);
    },
    async sCard(key) {
      return withBreaker("scard", (client) => client.scard(key), 0);
    },
    async takeLock(key, ttlMs) {
      const token = randomUUID();
      const lockKey = `lock:${key}`;
      const acquired = await withBreaker(
        "takeLock",
        (client) =>
          client.set(lockKey, token, "PX", Math.max(1, ttlMs), "NX"),
        null,
      );
      if (acquired !== "OK") return null;
      return async () => {
        await withBreaker(
          "releaseLock",
          (client) => client.eval(RELEASE_LOCK_SCRIPT, 1, lockKey, token),
          0,
        );
      };
    },
  };

  return facade;
}

export interface TieredRecordCacheOptions {
  readonly prefix: string;
  readonly positiveTtlMs: number;
  readonly negativeTtlMs: number;
  readonly maxEntries?: number;
}

export interface TieredRecordCache<T> {
  getOrLoad(key: string, loader: () => Promise<T | null>): Promise<T | null>;
  set(key: string, value: T | null): Promise<void>;
  invalidate(key: string): Promise<void>;
  clearLocal(): void;
}

interface TieredL1Entry<T> {
  readonly value: T | null;
  readonly expiresAtMs: number;
}

const TieredNullSentinel = "__null__";

/**
 * Centralized two-tier (bounded L1 memory + Redis L2) record cache with
 * negative caching and singleflight request coalescing for DB helpers.
 */
export function createTieredRecordCache<T>(
  cache: CacheFacade,
  options: TieredRecordCacheOptions,
): TieredRecordCache<T> {
  const maxEntries = Math.max(1, options.maxEntries ?? 5_000);
  const l1 = new Map<string, TieredL1Entry<T>>();
  const inflight = new Map<string, Promise<T | null>>();
  let clearEpoch = 0;
  const keyEpochs = new Map<string, number>();

  const bumpKeyEpoch = (key: string): void => {
    keyEpochs.set(key, (keyEpochs.get(key) ?? 0) + 1);
  };

  const redisKey = (key: string): string => `${options.prefix}${key}`;

  function getL1(key: string): TieredL1Entry<T> | undefined {
    const entry = l1.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= Date.now()) {
      l1.delete(key);
      return undefined;
    }
    return entry;
  }

  function setL1(key: string, value: T | null, ttlMs: number): void {
    if (l1.size >= maxEntries && !l1.has(key)) {
      const oldestKey = l1.keys().next().value;
      if (oldestKey !== undefined) l1.delete(oldestKey);
    }
    l1.delete(key);
    l1.set(key, { value, expiresAtMs: Date.now() + ttlMs });
  }

  async function writeThrough(key: string, value: T | null): Promise<void> {
    const ttl = value !== null ? options.positiveTtlMs : options.negativeTtlMs;
    setL1(key, value, ttl);
    if (!cache.distributed) return;
    try {
      if (value !== null) {
        await cache.set(redisKey(key), value, ttl);
      } else {
        await cache.setString(redisKey(key), TieredNullSentinel, ttl);
      }
    } catch {
      return;
    }
  }

  return {
    async getOrLoad(key, loader) {
      const hit = getL1(key);
      if (hit !== undefined) return hit.value;

      const existingFlight = inflight.get(key);
      if (existingFlight) return existingFlight;

      const startClearEpoch = clearEpoch;
      const startKeyEpoch = keyEpochs.get(key) ?? 0;
      const isFresh = (): boolean =>
        clearEpoch === startClearEpoch &&
        (keyEpochs.get(key) ?? 0) === startKeyEpoch;

      const flight = (async (): Promise<T | null> => {
        if (cache.distributed) {
          try {
            const raw = await cache.getString(redisKey(key));
            if (raw === TieredNullSentinel) {
              if (isFresh()) setL1(key, null, options.negativeTtlMs);
              return null;
            }
            if (raw !== null) {
              const parsed = JSON.parse(raw) as T;
              if (isFresh()) setL1(key, parsed, options.positiveTtlMs);
              return parsed;
            }
          } catch {
            // Fall through to loader on Redis or JSON error.
          }
        }

        const loaded = (await loader()) ?? null;
        if (isFresh()) {
          await writeThrough(key, loaded);
        }
        return loaded;
      })();

      inflight.set(key, flight);
      try {
        return await flight;
      } finally {
        if (inflight.get(key) === flight) inflight.delete(key);
      }
    },
    async set(key, value) {
      bumpKeyEpoch(key);
      inflight.delete(key);
      await writeThrough(key, value);
    },
    async invalidate(key) {
      bumpKeyEpoch(key);
      inflight.delete(key);
      l1.delete(key);
      if (cache.distributed) {
        await cache.del(redisKey(key)).catch(() => undefined);
      }
    },
    clearLocal() {
      clearEpoch += 1;
      l1.clear();
      inflight.clear();
    },
  };
}
