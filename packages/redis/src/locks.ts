import { logger } from "@lumi/observability";
import type Redis from "ioredis";
import { createKeys, TTL } from "./keys.js";

const keys = createKeys();
export const RELEASE_LOCK_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export interface LockOptions {
  readonly ttlMs?: number;
  readonly retryMs?: number;
  readonly maxRetries?: number;
}

export class DistributedLock {
  private readonly redis: Redis;
  private readonly key: string;
  private readonly ttlMs: number;
  private readonly retryMs: number;
  private readonly maxRetries: number;
  private acquired = false;
  private token: string | null = null;

  constructor(redis: Redis, key: string, options: LockOptions = {}) {
    this.redis = redis;
    this.key = keys.lock(key);
    this.ttlMs = options.ttlMs ?? TTL.lock * 1_000;
    this.retryMs = options.retryMs ?? 100;
    this.maxRetries = Math.max(0, options.maxRetries ?? 50);
  }

  async acquire(): Promise<boolean> {
    if (this.acquired) return true;

    const token = crypto.randomUUID();
    for (let i = 0; i <= this.maxRetries; i++) {
      const result = await this.redis.set(
        this.key,
        token,
        "PX",
        this.ttlMs,
        "NX",
      );
      if (result === "OK") {
        this.acquired = true;
        this.token = token;
        return true;
      }
      if (i < this.maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, this.retryMs));
      }
    }
    return false;
  }

  async release(): Promise<void> {
    const token = this.token;
    if (!this.acquired || token === null) return;
    this.acquired = false;
    this.token = null;
    try {
      await this.redis.eval(RELEASE_LOCK_SCRIPT, 1, this.key, token);
    } catch (error) {
      logger.error("distributed lock release failed", {
        key: this.key,
        error,
      });
    }
  }
}
