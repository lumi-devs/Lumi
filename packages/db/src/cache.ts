import { randomUUID } from "node:crypto";
import { logger } from "@lumi/observability";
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

const ReleaseLockScript =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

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

  function invalidateFlight(key: string): void {
    if (flights.has(key)) {
      flights.delete(key);
    }
    if (generations.has(key)) {
      generations.set(key, (generations.get(key) ?? 0) + 1);
    }
  }

  async function getRaw(key: string): Promise<string | null> {
    if (!redis) return null;
    return redis.get(key);
  }

  async function incrementBy(
    key: string,
    amount: number,
    ttlMs?: number,
  ): Promise<number> {
    if (!redis) return 0;
    if (!ttlMs) return redis.incrby(key, amount);
    const result = await redis.eval(
      IncrTtlScript,
      1,
      key,
      amount,
      Math.max(1, ttlMs),
    );
    return Number(result);
  }

  async function updateSet(
    op: "sadd" | "srem",
    key: string,
    members: string | readonly string[],
  ): Promise<number> {
    if (!redis) return 0;
    const values = typeof members === "string" ? [members] : [...members];
    if (values.length === 0) return 0;
    return op === "sadd"
      ? redis.sadd(key, ...values)
      : redis.srem(key, ...values);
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
      if (!redis) {
        for (const key of uniqueKeys) result.set(key, null);
        return result;
      }
      const rawValues = await redis.mget(...uniqueKeys);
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
      if (!redis) return;
      const payload = JSON.stringify(value);
      if (ttlMs === undefined) {
        await redis.set(key, payload);
        return;
      }
      await redis.set(key, payload, "PX", Math.max(1, ttlMs));
    },
    async setString(key, value, ttlMs) {
      invalidateFlight(key);
      if (!redis) return;
      if (ttlMs === undefined) {
        await redis.set(key, value);
        return;
      }
      await redis.set(key, value, "PX", Math.max(1, ttlMs));
    },
    async del(key) {
      invalidateFlight(key);
      if (!redis) return;
      await redis.del(key);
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
        if (canUseRedis()) {
          try {
            const cached = await facade.get<T>(key);
            recordRedisSuccess();
            if (cached !== null) return cached;
          } catch (error) {
            recordRedisFailure("getOrLoad.get", error);
          }
        }

        const loaded = await loader();
        if (loaded === null || loaded === undefined) return null;

        if (generations.get(key) === generation && canUseRedis()) {
          try {
            if (redis) {
              const payload = JSON.stringify(loaded);
              await redis.set(key, payload, "PX", Math.max(1, ttlMs));
              recordRedisSuccess();
            }
          } catch (error) {
            recordRedisFailure("getOrLoad.set", error);
          }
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
      if (!redis) return false;
      const result = await redis.set(
        key,
        value,
        "PX",
        Math.max(1, ttlMs),
        "NX",
      );
      return result === "OK";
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
      if (!redis) return [];
      return redis.smembers(key);
    },
    async sCard(key) {
      if (!redis) return 0;
      return redis.scard(key);
    },
    async takeLock(key, ttlMs) {
      if (!redis) return null;
      const token = randomUUID();
      const lockKey = `lock:${key}`;
      const acquired = await redis.set(
        lockKey,
        token,
        "PX",
        Math.max(1, ttlMs),
        "NX",
      );
      if (acquired !== "OK") return null;
      return async () => {
        try {
          await redis.eval(ReleaseLockScript, 1, lockKey, token);
        } catch (error) {
          logger.error("cache facade lock release failed", {
            key: lockKey,
            error,
          });
        }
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

      const flight = (async (): Promise<T | null> => {
        if (cache.distributed) {
          try {
            const raw = await cache.getString(redisKey(key));
            if (raw === TieredNullSentinel) {
              setL1(key, null, options.negativeTtlMs);
              return null;
            }
            if (raw !== null) {
              const parsed = JSON.parse(raw) as T;
              setL1(key, parsed, options.positiveTtlMs);
              return parsed;
            }
          } catch {
            // Fall through to loader on Redis or JSON error.
          }
        }

        const loaded = (await loader()) ?? null;
        await writeThrough(key, loaded);
        return loaded;
      })();

      inflight.set(key, flight);
      try {
        return await flight;
      } finally {
        inflight.delete(key);
      }
    },
    set: writeThrough,
    async invalidate(key) {
      l1.delete(key);
      if (cache.distributed) {
        await cache.del(redisKey(key)).catch(() => undefined);
      }
    },
    clearLocal() {
      l1.clear();
    },
  };
}
