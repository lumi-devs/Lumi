import { randomUUID } from "node:crypto";
import { logger } from "@lumi/foundation";
import type { Redis } from "ioredis";

export interface CacheFacade {
  readonly distributed: boolean;
  get<T>(key: string): Promise<T | null>;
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
    return op === "sadd" ? redis.sadd(key, ...values) : redis.srem(key, ...values);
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
