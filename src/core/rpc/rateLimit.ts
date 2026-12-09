export interface RateLimitPolicy {
  /** Maximum requests allowed per caller inside one window. */
  readonly max: number;
  /** Window length in milliseconds. */
  readonly windowMs: number;
}

export const DefaultRateLimitPolicy: RateLimitPolicy = Object.freeze({
  max: 300,
  windowMs: 60_000,
});

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  /** Epoch milliseconds at which the caller's window resets. */
  readonly resetAtMs: number;
  /** Whole seconds a rejected caller must wait; zero when allowed. */
  readonly retryAfterSeconds: number;
}

export interface RateLimiter {
  take(
    key: string,
    now?: number,
  ): RateLimitDecision | Promise<RateLimitDecision>;
}

export interface RateWindowStore {
  increment(input: {
    key: string;
    windowMs: number;
    maxCallers: number;
    now: number;
  }): Promise<{ count: number; ttlMs: number }>;
}

export interface RateLimitRedis {
  eval(
    script: string,
    numKeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
}

const DefaultMaxCallers = 2_048;

/**
 * In-memory sliding-window limiter. Production uses
 * `RedisFixedWindowRateLimiter`; this implementation is for tests and
 * single-process tooling.
 *
 * Every caller keeps at most `policy.max` timestamps, and the caller table is
 * bounded: expired entries are swept first, then the oldest callers are
 * evicted, so an attacker cannot grow the map without bound.
 */
export class SlidingWindowRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, number[]>();

  constructor(
    private readonly policy: RateLimitPolicy = DefaultRateLimitPolicy,
    private readonly maxCallers = DefaultMaxCallers,
  ) {}

  take(key: string, now = Date.now()): RateLimitDecision {
    const cutoff = now - this.policy.windowMs;
    const active = (this.windows.get(key) ?? []).filter(
      (timestamp) => timestamp > cutoff,
    );

    if (active.length >= this.policy.max) {
      const resetAtMs = active[0]! + this.policy.windowMs;
      this.windows.set(key, active);
      return {
        allowed: false,
        limit: this.policy.max,
        remaining: 0,
        resetAtMs,
        retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - now) / 1_000)),
      };
    }

    active.push(now);
    this.windows.set(key, active);
    this.evict(cutoff);

    return {
      allowed: true,
      limit: this.policy.max,
      remaining: this.policy.max - active.length,
      resetAtMs: active[0]! + this.policy.windowMs,
      retryAfterSeconds: 0,
    };
  }

  get size(): number {
    return this.windows.size;
  }

  private evict(cutoff: number): void {
    if (this.windows.size <= this.maxCallers) return;
    for (const [key, timestamps] of this.windows) {
      const last = timestamps.at(-1);
      if (last === undefined || last <= cutoff) {
        this.windows.delete(key);
      }
      if (this.windows.size <= this.maxCallers) return;
    }
    while (this.windows.size > this.maxCallers) {
      const oldestKey = this.windows.keys().next().value;
      if (oldestKey === undefined) return;
      this.windows.delete(oldestKey);
    }
  }
}

const IncrementScript = `
local key = KEYS[1]
local index = KEYS[2]
local windowMs = tonumber(ARGV[1])
local maxCallers = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local count = redis.call('INCR', key)
if count == 1 then
  redis.call('PEXPIRE', key, windowMs + 1000)
  redis.call('ZADD', index, now, key)
  local size = redis.call('ZCARD', index)
  if size > maxCallers then
    local evicted = redis.call('ZRANGE', index, 0, size - maxCallers - 1)
    for i = 1, #evicted do
      redis.call('DEL', evicted[i])
      redis.call('ZREM', index, evicted[i])
    end
  end
end
local pttl = redis.call('PTTL', key)
return {count, pttl}
`;

export class RedisRateWindowStore implements RateWindowStore {
  constructor(
    private readonly redis: RateLimitRedis,
    private readonly keyPrefix = "lumi:rpc:ratelimit",
  ) {}

  async increment(input: {
    key: string;
    windowMs: number;
    maxCallers: number;
    now: number;
  }): Promise<{ count: number; ttlMs: number }> {
    const result = (await this.redis.eval(
      IncrementScript,
      2,
      input.key,
      `${this.keyPrefix}:index`,
      input.windowMs,
      input.maxCallers,
      input.now,
    )) as [number | string, number | string] | null;
    if (!Array.isArray(result) || result.length !== 2) {
      throw new Error("Rate-limit store returned an unexpected response.");
    }
    return {
      count: Number(result[0]),
      ttlMs: Number(result[1]),
    };
  }
}

/**
 * Fixed-window limiter shared by every replica. The window key carries the
 * bucket start so it is naturally bounded to `maxCallers` live keys, and the
 * index sorted set evicts the oldest keys when a deployment exceeds that cap.
 */
export class RedisFixedWindowRateLimiter implements RateLimiter {
  constructor(
    private readonly store: RateWindowStore,
    private readonly policy: RateLimitPolicy = DefaultRateLimitPolicy,
    private readonly maxCallers = DefaultMaxCallers,
    private readonly keyPrefix = "lumi:rpc:ratelimit",
  ) {}

  async take(key: string, now = Date.now()): Promise<RateLimitDecision> {
    const bucket = Math.floor(now / this.policy.windowMs);
    const windowKey = `${this.keyPrefix}:${bucket}:${key}`;
    const { count, ttlMs } = await this.store.increment({
      key: windowKey,
      windowMs: this.policy.windowMs,
      maxCallers: this.maxCallers,
      now,
    });
    const resetAtMs = now + (ttlMs > 0 ? ttlMs : this.policy.windowMs);
    const allowed = count <= this.policy.max;
    return {
      allowed,
      limit: this.policy.max,
      remaining: Math.max(0, this.policy.max - count),
      resetAtMs,
      retryAfterSeconds: allowed
        ? 0
        : Math.max(1, Math.ceil((resetAtMs - now) / 1_000)),
    };
  }
}

export function createRateLimiter(options: {
  redis: RateLimitRedis;
  policy?: RateLimitPolicy;
  maxCallers?: number;
}): RateLimiter {
  return new RedisFixedWindowRateLimiter(
    new RedisRateWindowStore(options.redis),
    options.policy ?? DefaultRateLimitPolicy,
    options.maxCallers ?? DefaultMaxCallers,
  );
}

export function rateLimitHeaders(
  decision: RateLimitDecision,
): Record<string, string> {
  return {
    "x-ratelimit-limit": String(decision.limit),
    "x-ratelimit-remaining": String(decision.remaining),
    "x-ratelimit-reset": String(Math.ceil(decision.resetAtMs / 1_000)),
  };
}
