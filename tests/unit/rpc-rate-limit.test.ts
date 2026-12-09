import { describe, expect, it } from "vitest";
import {
  type RateWindowStore,
  RedisFixedWindowRateLimiter,
} from "../../src/core/rpc/rateLimit.js";

class SharedWindowStore implements RateWindowStore {
  readonly counts = new Map<string, number>();
  readonly limits: number[] = [];

  async increment(input: {
    key: string;
    windowMs: number;
    maxCallers: number;
    now: number;
  }): Promise<{ count: number; ttlMs: number }> {
    this.limits.push(input.maxCallers);
    const count = (this.counts.get(input.key) ?? 0) + 1;
    this.counts.set(input.key, count);
    return { count, ttlMs: input.windowMs };
  }
}

describe("RedisFixedWindowRateLimiter", () => {
  it("shares one window across limiter instances", async () => {
    const store = new SharedWindowStore();
    const policy = { max: 2, windowMs: 1_000 };
    const replicaA = new RedisFixedWindowRateLimiter(store, policy, 16);
    const replicaB = new RedisFixedWindowRateLimiter(store, policy, 16);

    expect(await replicaA.take("token:abc", 10)).toMatchObject({
      allowed: true,
      remaining: 1,
    });
    expect(await replicaB.take("token:abc", 20)).toMatchObject({
      allowed: true,
      remaining: 0,
    });

    const blocked = await replicaA.take("token:abc", 30);
    expect(blocked).toMatchObject({
      allowed: false,
      remaining: 0,
      limit: 2,
    });
    expect(blocked.retryAfterSeconds).toBe(1);

    expect(await replicaB.take("token:abc", 1_000)).toMatchObject({
      allowed: true,
      remaining: 1,
    });
  });

  it("passes the caller cap through to the store", async () => {
    const store = new SharedWindowStore();
    const limiter = new RedisFixedWindowRateLimiter(
      store,
      { max: 10, windowMs: 60_000 },
      7,
    );
    await limiter.take("ip:127.0.0.1", 0);
    expect(store.limits).toEqual([7]);
  });
});
