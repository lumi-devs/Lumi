import { logger } from "@lumi/observability";
import { type Codec, createCodec } from "./codec.js";

export interface CacheRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, unit: "PX", ttlMs: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export interface CacheOptions {
  readonly redis: CacheRedis;
  readonly invalidation: InvalidationBus;
  readonly metrics?: CacheMetrics;
  readonly defaultNegativeTtlMs: number;
  readonly l1MaxSize?: number;
  readonly l1TtlMs: number;
}

export interface InvalidationBus {
  subscribe(listener: (keys: string[]) => void): () => void;
  invalidate(keys: string[]): Promise<void>;
  onResync(listener: () => void): () => void;
}

export interface CacheMetrics {
  recordL1Hit(namespace: string): void;
  recordL2Hit(namespace: string): void;
  recordMiss(namespace: string): void;
  recordWrite(namespace: string): void;
  recordEviction(namespace: string): void;
  recordInvalidation(namespace: string): void;
  recordFillDuration(namespace: string, durationMs: number): void;
  recordStaleWrite(namespace: string): void;
}

export interface NamespacedCache<T> {
  getOrLoad<V = T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<V | null>,
    options?: { negativeTtlMs?: number },
  ): Promise<V | null>;
  set<V = T>(key: string, value: V, ttlMs: number): Promise<void>;
  delete(...keys: string[]): Promise<void>;
  namespace(name: string): NamespacedCache<T>;
  close(): void;
}

interface L1Entry<T> {
  value: T | null;
  expiresAt: number;
}

interface LoadFlight<T> {
  promise: Promise<T | null>;
  generation: number;
}

function applyJitter(ttlMs: number): number {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return 0;
  const factor = 0.9 + Math.random() * 0.2;
  return Math.max(1, Math.round(ttlMs * factor));
}

function normalizeNamespace(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new Error("Cache namespace must not be empty");
  }
  const segments = trimmed.split(":");
  for (const segment of segments) {
    if (segment.length === 0) {
      throw new Error(`Cache namespace "${name}" contains an empty segment`);
    }
    if (/[*?[\]\\\s]/.test(segment)) {
      throw new Error(
        `Cache namespace "${name}" contains invalid characters (wildcards, backslash, or whitespace)`,
      );
    }
  }
  return segments.join(":");
}

class CircuitBreaker {
  private failures = 0;
  private state: "closed" | "open" | "half-open" = "closed";
  private openedAt = 0;

  constructor(
    private readonly failureThreshold = 5,
    private readonly resetTimeoutMs = 30_000,
  ) {}

  async execute<R>(
    operation: string,
    fn: () => Promise<R>,
    fallback: R,
  ): Promise<R> {
    if (this.state === "open") {
      if (Date.now() - this.openedAt < this.resetTimeoutMs) {
        return fallback;
      }
      this.state = "half-open";
    }

    try {
      const result = await fn();
      this.failures = 0;
      this.state = "closed";
      return result;
    } catch (error) {
      this.failures += 1;
      if (
        this.state === "half-open" ||
        this.failures >= this.failureThreshold
      ) {
        this.state = "open";
        this.openedAt = Date.now();
      }
      logger.warn("cache redis operation failed", {
        operation,
        state: this.state,
        failures: this.failures,
        error,
      });
      return fallback;
    }
  }
}

class CacheCore<T> {
  private readonly redis: CacheRedis;
  private readonly invalidation: InvalidationBus;
  private readonly metrics?: CacheMetrics;
  private readonly defaultNegativeTtlMs: number;
  private readonly l1MaxSize: number;
  private readonly l1TtlMs: number;
  private readonly codec: Codec<T>;

  readonly l1 = new Map<string, L1Entry<T>>();
  readonly flights = new Map<string, LoadFlight<T>>();
  private readonly loadGenerations = new Map<string, number>();
  private readonly invalidationEpochs = new Map<string, number>();
  private readonly circuitBreaker = new CircuitBreaker();
  private readonly disposers: Array<() => void> = [];

  constructor(options: CacheOptions) {
    this.redis = options.redis;
    this.invalidation = options.invalidation;
    this.metrics = options.metrics;
    this.defaultNegativeTtlMs = options.defaultNegativeTtlMs;
    this.l1MaxSize = options.l1MaxSize ?? 10_000;
    this.l1TtlMs = options.l1TtlMs;
    this.codec = createCodec<T>();
    this.disposers.push(
      this.invalidation.subscribe((keys) => this.discard(keys)),
      this.invalidation.onResync(() => this.resync()),
    );
  }

  close(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.l1.clear();
    this.flights.clear();
    this.loadGenerations.clear();
    this.invalidationEpochs.clear();
  }

  private resync(): void {
    for (const prefix of [...this.invalidationEpochs.keys()]) {
      this.bumpEpoch(prefix);
    }
    this.l1.clear();
    for (const fullKey of [...this.flights.keys()]) this.markDiscarded(fullKey);
  }

  private epoch(prefix: string): number {
    const current = this.invalidationEpochs.get(prefix);
    if (current !== undefined) return current;
    this.invalidationEpochs.set(prefix, 0);
    return 0;
  }

  private bumpEpoch(prefix: string): void {
    this.invalidationEpochs.set(prefix, this.epoch(prefix) + 1);
  }

  private epochOwner(fullKey: string): string | null {
    let owner: string | null = null;
    for (const prefix of this.invalidationEpochs.keys()) {
      if (!fullKey.startsWith(prefix)) continue;
      if (owner === null || prefix.length > owner.length) owner = prefix;
    }
    return owner;
  }

  private discard(keys: readonly string[]): void {
    for (const fullKey of keys) this.discardKey(fullKey);
  }

  private discardKey(fullKey: string): void {
    const owner = this.epochOwner(fullKey);
    if (owner !== null) this.bumpEpoch(owner);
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
    if (entry.expiresAt <= Date.now()) {
      this.l1.delete(fullKey);
      return undefined;
    }

    this.l1.delete(fullKey);
    this.l1.set(fullKey, entry);
    return entry;
  }

  private setL1(
    label: string,
    fullKey: string,
    value: T | null,
    ttlMs: number,
  ): void {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) return;
    const effectiveTtlMs = Math.min(ttlMs, this.l1TtlMs);
    if (!Number.isFinite(effectiveTtlMs) || effectiveTtlMs <= 0) return;
    if (this.l1.has(fullKey)) this.l1.delete(fullKey);
    while (this.l1.size >= this.l1MaxSize) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey === undefined) break;
      this.l1.delete(oldestKey);
      this.metrics?.recordEviction(label);
    }
    this.l1.set(fullKey, {
      value,
      expiresAt: Date.now() + effectiveTtlMs,
    });
  }

  async getOrLoad(
    prefix: string,
    label: string,
    key: string,
    ttlMs: number,
    loader: () => Promise<T | null>,
    options?: { negativeTtlMs?: number },
  ): Promise<T | null> {
    const fullKey = `${prefix}${key}`;

    const cached = this.getL1(fullKey);
    if (cached) {
      this.metrics?.recordL1Hit(label);
      return cached.value;
    }

    const existingFlight = this.flights.get(fullKey);
    if (existingFlight) return existingFlight.promise;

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
      prefix,
      label,
      fullKey,
      ttlMs,
      loader,
      options?.negativeTtlMs ?? this.defaultNegativeTtlMs,
      generation,
    ).then(resolve, reject);
    return promise;
  }

  private async dropIfStill(fullKey: string, encoded: string): Promise<void> {
    const current = await this.redis.get(fullKey);
    if (current === encoded) await this.redis.del(fullKey);
  }

  private async runFlight(
    prefix: string,
    label: string,
    fullKey: string,
    ttlMs: number,
    loader: () => Promise<T | null>,
    negativeTtlMs: number,
    generation: number,
  ): Promise<T | null> {
    const startedAt = Date.now();
    try {
      const epoch = this.epoch(prefix);
      const redisValue = await this.circuitBreaker.execute(
        "get",
        () => this.redis.get(fullKey),
        null,
      );
      if (redisValue !== null) {
        try {
          const decoded = this.codec.decode(redisValue);
          const fresh =
            this.epoch(prefix) === epoch &&
            (this.loadGenerations.get(fullKey) ?? 0) === generation;
          if (fresh) {
            this.setL1(
              label,
              fullKey,
              decoded,
              decoded === null ? negativeTtlMs : ttlMs,
            );
          }
          this.metrics?.recordL2Hit(label);
          return decoded;
        } catch (error) {
          logger.warn("cache decode failed; reloading from source", {
            key: fullKey,
            error,
          });
        }
      }

      this.metrics?.recordMiss(label);
      const value = await loader();
      if ((this.loadGenerations.get(fullKey) ?? 0) !== generation) {
        this.metrics?.recordStaleWrite(label);
        return value;
      }

      const writeTtlMs = value === null ? negativeTtlMs : ttlMs;
      const jitteredTtlMs = applyJitter(writeTtlMs);
      if (jitteredTtlMs > 0) {
        const encoded =
          value === null ? this.codec.encodeNull() : this.codec.encode(value);
        await this.circuitBreaker.execute(
          "set",
          () => this.redis.set(fullKey, encoded, "PX", jitteredTtlMs),
          undefined,
        );

        if ((this.loadGenerations.get(fullKey) ?? 0) !== generation) {
          this.metrics?.recordStaleWrite(label);
          await this.dropIfStill(fullKey, encoded).catch((error: unknown) => {
            logger.error("cache stale write cleanup failed", {
              key: fullKey,
              error,
            });
          });
          return value;
        }

        this.setL1(label, fullKey, value, writeTtlMs);
        if (value !== null) this.metrics?.recordWrite(label);
      }
      this.metrics?.recordFillDuration(label, Date.now() - startedAt);
      return value;
    } finally {
      const current = this.flights.get(fullKey);
      if (current?.generation === generation) {
        this.flights.delete(fullKey);
      }
      if (!this.flights.has(fullKey)) {
        this.loadGenerations.delete(fullKey);
      }
    }
  }

  async set(
    prefix: string,
    label: string,
    key: string,
    value: T,
    ttlMs: number,
  ): Promise<void> {
    const jitteredTtlMs = applyJitter(ttlMs);
    if (jitteredTtlMs <= 0) {
      await this.delete(prefix, label, key);
      return;
    }

    const fullKey = `${prefix}${key}`;

    this.discardKey(fullKey);
    const epoch = this.epoch(prefix);
    const encoded = this.codec.encode(value);
    await this.circuitBreaker.execute(
      "set",
      () => this.redis.set(fullKey, encoded, "PX", jitteredTtlMs),
      undefined,
    );
    const shouldHydrateL1 = this.epoch(prefix) === epoch;
    await this.invalidation.invalidate([fullKey]).catch((error: unknown) => {
      logger.warn("cache invalidation publish failed", {
        key: fullKey,
        error,
      });
    });
    if (shouldHydrateL1) {
      this.setL1(label, fullKey, value, ttlMs);
    }
    this.metrics?.recordWrite(label);
  }

  async delete(
    prefix: string,
    label: string,
    ...keys: string[]
  ): Promise<void> {
    if (keys.length === 0) return;

    const fullKeys = keys.map((key) => `${prefix}${key}`);
    for (const fullKey of fullKeys) this.discardKey(fullKey);

    await this.circuitBreaker.execute(
      "del",
      () => this.redis.del(...fullKeys),
      undefined,
    );
    await this.invalidation
      .invalidate(fullKeys)
      .catch((error: unknown) => {
        logger.warn("cache invalidation publish failed", {
          keys: fullKeys,
          error,
        });
      });

    this.metrics?.recordInvalidation(label);
  }
}

class NamespacedCacheView<T> implements NamespacedCache<T> {
  constructor(
    protected readonly core: CacheCore<T>,
    private readonly namespacePrefix: string,
    private readonly label: string,
  ) {}

  namespace(name: string): NamespacedCache<T> {
    const normalized = normalizeNamespace(name);
    return new NamespacedCacheView<T>(
      this.core,
      `${this.namespacePrefix}${normalized}:`,
      `${this.namespacePrefix}${normalized}`,
    );
  }

  getOrLoad<V = T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<V | null>,
    options?: { negativeTtlMs?: number },
  ): Promise<V | null> {
    return this.core.getOrLoad(
      this.namespacePrefix,
      this.label,
      key,
      ttlMs,
      loader as unknown as () => Promise<T | null>,
      options,
    ) as Promise<V | null>;
  }

  set<V = T>(key: string, value: V, ttlMs: number): Promise<void> {
    return this.core.set(
      this.namespacePrefix,
      this.label,
      key,
      value as unknown as T,
      ttlMs,
    );
  }

  delete(...keys: string[]): Promise<void> {
    return this.core.delete(this.namespacePrefix, this.label, ...keys);
  }

  close(): void {}
}

export class Cache<T = unknown> extends NamespacedCacheView<T> {
  constructor(options: CacheOptions) {
    super(new CacheCore<T>(options), "", "default");
  }

  override close(): void {
    this.core.close();
  }
}

export function createCache<T>(options: CacheOptions): Cache<T> {
  return new Cache<T>(options);
}
