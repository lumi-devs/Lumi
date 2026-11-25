import { logger } from "@lumi/foundation";
import { type Codec, createCodec } from "./codec.js";
export interface CacheRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, unit: "PX", ttlMs: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  mget(...keys: string[]): Promise<(string | null)[]>;

  eval?(
    script: string,
    numKeys: number,
    key: string,
    value: string,
  ): Promise<unknown>;
}

export interface CacheOptions {
  readonly redis: CacheRedis;
  readonly invalidation: InvalidationBus;
  readonly metrics?: CacheMetrics;
  readonly defaultTtlMs?: number;
  readonly defaultNegativeTtlMs?: number;
  readonly l1MaxSize?: number;
  readonly l1MaxTtlMs?: number;
}

export interface InvalidationBus {
  subscribe(namespace: string, listener: (keys: string[]) => void): () => void;
  invalidate(namespace: string, keys: string[]): Promise<void>;
  onResync(listener: () => void): () => void;
}

export interface CacheMetrics {
  recordHit(namespace: string): void;
  recordMiss(namespace: string): void;
  recordNegativeHit(namespace: string): void;
  recordWrite(namespace: string): void;
  recordEviction(namespace: string): void;
  recordInvalidation(namespace: string): void;
  recordFillDuration(namespace: string, durationMs: number): void;
  recordStaleWrite(namespace: string): void;
}

export interface NamespacedCache<T> {
  get(key: string): Promise<T | null>;
  getOrLoad(
    key: string,
    ttlMs: number,
    loader: () => Promise<T | null>,
    options?: { negativeTtlMs?: number },
  ): Promise<T | null>;
  getMany(keys: string[]): Promise<Map<string, T | null>>;
  set(key: string, value: T, ttlMs: number): Promise<void>;
  delete(...keys: string[]): Promise<void>;
  namespace(name: string): NamespacedCache<T>;
}

interface L1Entry<T> {
  value: T | null;
  expiresAt: number;
}

interface LoadFlight<T> {
  promise: Promise<T | null>;
  generation: number;
}

const DELETE_IF_VALUE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

interface CacheState<T> {
  l1: Map<string, L1Entry<T>>;
  flights: Map<string, LoadFlight<T>>;
  loadGenerations: Map<string, number>;
}

export class Cache<T = unknown> implements NamespacedCache<T> {
  private readonly redis: CacheRedis;
  private readonly invalidation: InvalidationBus;
  private readonly metrics?: CacheMetrics;
  private readonly defaultTtlMs: number;
  private readonly defaultNegativeTtlMs: number;
  private readonly l1MaxSize: number;
  private readonly l1MaxTtlMs: number;
  private readonly codec: Codec<T>;

  private readonly l1: Map<string, L1Entry<T>>;
  private readonly flights: Map<string, LoadFlight<T>>;
  private readonly loadGenerations: Map<string, number>;

  private namespacePrefix = "";
  private label = "default";

  constructor(options: CacheOptions, shared?: CacheState<T>) {
    this.redis = options.redis;
    this.invalidation = options.invalidation;
    this.metrics = options.metrics;
    this.defaultTtlMs = options.defaultTtlMs ?? 60_000;
    this.defaultNegativeTtlMs = options.defaultNegativeTtlMs ?? 15_000;
    this.l1MaxSize = options.l1MaxSize ?? 10_000;
    this.l1MaxTtlMs = options.l1MaxTtlMs ?? options.defaultTtlMs ?? 60_000;
    this.codec = createCodec<T>();

    if (shared) {
      this.l1 = shared.l1;
      this.flights = shared.flights;
      this.loadGenerations = shared.loadGenerations;
    } else {
      this.l1 = new Map();
      this.flights = new Map();
      this.loadGenerations = new Map();
      this.setupInvalidationHandlers();
    }
  }

  private setupInvalidationHandlers(): void {
    this.invalidation.subscribe("", (keys) => {
      this.discard(keys);
    });

    this.invalidation.onResync(() => {
      this.l1.clear();
      for (const fullKey of this.flights.keys()) this.markDiscarded(fullKey);
    });
  }

  namespace(name: string): NamespacedCache<T> {
    const child = new Cache<T>(
      {
        redis: this.redis,
        invalidation: this.invalidation,
        metrics: this.metrics,
        defaultTtlMs: this.defaultTtlMs,
        defaultNegativeTtlMs: this.defaultNegativeTtlMs,
        l1MaxSize: this.l1MaxSize,
        l1MaxTtlMs: this.l1MaxTtlMs,
      },
      {
        l1: this.l1,
        flights: this.flights,
        loadGenerations: this.loadGenerations,
      },
    );
    child.namespacePrefix = `${this.namespacePrefix}${name}:`;
    child.label = `${this.namespacePrefix}${name}`;
    return child;
  }

  private makeKey(key: string): string {
    return `${this.namespacePrefix}${key}`;
  }

  private discard(keys: readonly string[]): void {
    for (const fullKey of keys) {
      this.discardKey(fullKey);
    }
  }

  private discardKey(fullKey: string): void {
    this.l1.delete(fullKey);
    this.markDiscarded(fullKey);
  }

  private markDiscarded(fullKey: string): void {
    const flight = this.flights.get(fullKey);
    if (!flight) return;
    this.loadGenerations.set(fullKey, flight.generation + 1);

    this.flights.delete(fullKey);
  }

  private getL1(fullKey: string): L1Entry<T> | undefined {
    const entry = this.l1.get(fullKey);
    if (!entry) return undefined;
    if (entry.expiresAt < Date.now()) {
      this.l1.delete(fullKey);
      return undefined;
    }

    this.l1.delete(fullKey);
    this.l1.set(fullKey, entry);
    return entry;
  }

  private recordL1Hit(value: T | null): void {
    if (value === null) this.metrics?.recordNegativeHit(this.label);
    else this.metrics?.recordHit(this.label);
  }

  private setL1(fullKey: string, value: T | null, ttlMs: number): void {
    if (this.l1.has(fullKey)) this.l1.delete(fullKey);
    while (this.l1.size >= this.l1MaxSize) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey === undefined) break;
      this.l1.delete(oldestKey);
      this.metrics?.recordEviction(this.label);
    }
    this.l1.set(fullKey, {
      value,
      expiresAt: Date.now() + Math.min(ttlMs, this.l1MaxTtlMs),
    });
  }

  async get(key: string): Promise<T | null> {
    const fullKey = this.makeKey(key);

    const cached = this.getL1(fullKey);
    if (cached) {
      this.recordL1Hit(cached.value);
      return cached.value;
    }

    const redisValue = await this.redis.get(fullKey);
    if (redisValue === null) {
      this.metrics?.recordMiss(this.label);
      return null;
    }

    try {
      const decoded = this.codec.decode(redisValue);
      this.setL1(fullKey, decoded, this.defaultTtlMs);
      this.recordL1Hit(decoded);
      return decoded;
    } catch {
      this.metrics?.recordMiss(this.label);
      return null;
    }
  }

  async getOrLoad(
    key: string,
    ttlMs: number,
    loader: () => Promise<T | null>,
    options?: { negativeTtlMs?: number },
  ): Promise<T | null> {
    const fullKey = this.makeKey(key);

    const cached = this.getL1(fullKey);
    if (cached) {
      this.recordL1Hit(cached.value);
      return cached.value;
    }

    const existingFlight = this.flights.get(fullKey);
    if (existingFlight) return existingFlight.promise;

    this.metrics?.recordMiss(this.label);

    const generation = (this.loadGenerations.get(fullKey) ?? 0) + 1;
    let resolve!: (value: T | null) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T | null>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    this.flights.set(fullKey, { promise, generation });
    this.loadGenerations.set(fullKey, generation);
    void this.runFlight(
      fullKey,
      ttlMs,
      loader,
      options?.negativeTtlMs ?? this.defaultNegativeTtlMs,
      generation,
    ).then(resolve, reject);
    return promise;
  }

  private async dropIfStill(fullKey: string, encoded: string): Promise<void> {
    if (this.redis.eval) {
      await this.redis.eval(DELETE_IF_VALUE_SCRIPT, 1, fullKey, encoded);
      return;
    }

    const current = await this.redis.get(fullKey);
    if (current === encoded) await this.redis.del(fullKey);
  }

  private async runFlight(
    fullKey: string,
    ttlMs: number,
    loader: () => Promise<T | null>,
    negativeTtlMs: number,
    generation: number,
  ): Promise<T | null> {
    const startedAt = Date.now();
    try {
      const redisValue = await this.redis.get(fullKey);
      if (redisValue !== null) {
        try {
          const decoded = this.codec.decode(redisValue);
          const writeTtlMs = decoded === null ? negativeTtlMs : ttlMs;
          this.setL1(fullKey, decoded, writeTtlMs);
          this.recordL1Hit(decoded);
          return decoded;
        } catch {
          // ignore corrupted Redis value and proceed to reload
        }
      }

      const value = await loader();
      if ((this.loadGenerations.get(fullKey) ?? 0) !== generation) {
        this.metrics?.recordStaleWrite(this.label);
        return value;
      }

      const encoded =
        value === null ? this.codec.encodeNull() : this.codec.encode(value);
      const writeTtlMs = value === null ? negativeTtlMs : ttlMs;
      await this.redis.set(fullKey, encoded, "PX", writeTtlMs);

      if ((this.loadGenerations.get(fullKey) ?? 0) !== generation) {
        this.metrics?.recordStaleWrite(this.label);
        await this.dropIfStill(fullKey, encoded).catch((error: unknown) => {
          logger.error("cache stale write cleanup failed", {
            key: fullKey,
            error,
          });
        });
        return value;
      }

      this.setL1(fullKey, value, writeTtlMs);
      if (value !== null) this.metrics?.recordWrite(this.label);
      this.metrics?.recordFillDuration(this.label, Date.now() - startedAt);
      return value;
    } finally {
      const current = this.flights.get(fullKey);
      if (current?.generation === generation) {
        this.flights.delete(fullKey);
        this.loadGenerations.delete(fullKey);
      } else if (!current) {
        this.loadGenerations.delete(fullKey);
      }
    }
  }

  async getMany(keys: string[]): Promise<Map<string, T | null>> {
    const result = new Map<string, T | null>();
    const fullKeys = keys.map((key) => this.makeKey(key));
    const missingIndexes: number[] = [];

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const cached = this.getL1(fullKeys[i]!);
      if (cached) {
        result.set(key, cached.value);
        this.recordL1Hit(cached.value);
      } else {
        missingIndexes.push(i);
        result.set(key, null);
      }
    }

    if (missingIndexes.length === 0) return result;

    const redisValues = await this.redis.mget(
      ...missingIndexes.map((index) => fullKeys[index]!),
    );

    for (let i = 0; i < missingIndexes.length; i++) {
      const keyIndex = missingIndexes[i]!;
      const key = keys[keyIndex]!;
      const redisValue = redisValues[i];
      if (redisValue === null || redisValue === undefined) {
        this.metrics?.recordMiss(this.label);
        result.set(key, null);
        continue;
      }
      try {
        const decoded = this.codec.decode(redisValue);
        this.setL1(fullKeys[keyIndex]!, decoded, this.defaultTtlMs);
        result.set(key, decoded);
        this.recordL1Hit(decoded);
      } catch {
        this.metrics?.recordMiss(this.label);
        result.set(key, null);
      }
    }

    return result;
  }

  async set(key: string, value: T, ttlMs: number): Promise<void> {
    const fullKey = this.makeKey(key);

    this.discardKey(fullKey);
    const encoded = this.codec.encode(value);
    await this.redis.set(fullKey, encoded, "PX", ttlMs);
    this.setL1(fullKey, value, ttlMs);
    this.metrics?.recordWrite(this.label);
  }

  async delete(...keys: string[]): Promise<void> {
    const fullKeys = keys.map((key) => this.makeKey(key));
    for (const fullKey of fullKeys) this.discardKey(fullKey);

    if (fullKeys.length > 0) {
      await this.redis.del(...fullKeys);
      await this.invalidation.invalidate(this.label, fullKeys);
    }

    this.metrics?.recordInvalidation(this.label);
  }
}

export function createCache<T>(options: CacheOptions): Cache<T> {
  return new Cache<T>(options);
}
