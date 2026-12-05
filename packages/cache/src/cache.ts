import { logger } from "@lumi/foundation";
import { type Codec, createCodec } from "./codec.js";
export interface CacheRedisPipeline {
  set(key: string, value: string, unit: "PX", ttlMs: number): this;
  del(...keys: string[]): this;
  pttl?(key: string): this;
  exec(): Promise<unknown>;
}

export interface CacheRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, unit: "PX", ttlMs: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  pttl?(key: string): Promise<number>;
  scan?(
    cursor: string,
    matchFlag: "MATCH",
    pattern: string,
    countFlag: "COUNT",
    count: number,
  ): Promise<[string, string[]]>;
  pipeline?(): CacheRedisPipeline;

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

export interface CacheSetEntry<T> {
  readonly key: string;
  readonly value: T;
  readonly ttlMs?: number;
}

export interface NamespacedCache<T> {
  get<V = T>(key: string): Promise<V | null>;
  has(key: string): Promise<boolean>;
  getOrLoad<V = T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<V | null>,
    options?: { negativeTtlMs?: number },
  ): Promise<V | null>;
  getMany<V = T>(keys: readonly string[]): Promise<Map<string, V | null>>;
  getManyOrLoad<V = T>(
    keys: readonly string[],
    ttlMs: number,
    batchLoader: (
      missingKeys: readonly string[],
    ) => Promise<Record<string, V> | Map<string, V>>,
  ): Promise<Record<string, V | null>>;
  set<V = T>(key: string, value: V, ttlMs: number): Promise<void>;
  setMany<V = T>(
    entries: readonly CacheSetEntry<V>[],
    defaultTtlMs?: number,
  ): Promise<void>;
  delete(...keys: string[]): Promise<void>;
  clear(): Promise<void>;
  onInvalidate(listener: (keys: readonly string[]) => void): () => void;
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

function applyJitter(ttlMs: number): number {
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
  private readonly defaultTtlMs: number;
  private readonly defaultNegativeTtlMs: number;
  private readonly l1MaxSize: number;
  private readonly l1MaxTtlMs: number;
  private readonly codec: Codec<T>;

  readonly l1 = new Map<string, L1Entry<T>>();
  readonly flights = new Map<string, LoadFlight<T>>();
  private readonly loadGenerations = new Map<string, number>();
  private invalidationEpoch = 0;
  private readonly circuitBreaker = new CircuitBreaker();
  private readonly invalidateListeners = new Set<{
    prefix: string;
    listener: (keys: readonly string[]) => void;
  }>();

  constructor(options: CacheOptions) {
    this.redis = options.redis;
    this.invalidation = options.invalidation;
    this.metrics = options.metrics;
    this.defaultTtlMs = options.defaultTtlMs ?? 60_000;
    this.defaultNegativeTtlMs = options.defaultNegativeTtlMs ?? 15_000;
    this.l1MaxSize = options.l1MaxSize ?? 10_000;
    this.l1MaxTtlMs = options.l1MaxTtlMs ?? options.defaultTtlMs ?? 60_000;
    this.codec = createCodec<T>();
    this.setupInvalidationHandlers();
  }

  onInvalidate(
    prefix: string,
    listener: (keys: readonly string[]) => void,
  ): () => void {
    const entry = { prefix, listener };
    this.invalidateListeners.add(entry);
    return () => {
      this.invalidateListeners.delete(entry);
    };
  }

  private setupInvalidationHandlers(): void {
    this.invalidation.subscribe("", (keys) => {
      this.discard(keys);
    });

    this.invalidation.onResync(() => {
      this.invalidationEpoch += 1;
      this.l1.clear();
      for (const fullKey of this.flights.keys()) this.markDiscarded(fullKey);
      for (const { listener } of this.invalidateListeners) {
        listener([]);
      }
    });
  }

  private discard(keys: readonly string[]): void {
    for (const fullKey of keys) {
      this.discardKey(fullKey);
    }
    this.notifyInvalidateListeners(keys);
  }

  private notifyInvalidateListeners(fullKeys: readonly string[]): void {
    if (this.invalidateListeners.size === 0 || fullKeys.length === 0) return;
    for (const { prefix, listener } of this.invalidateListeners) {
      const matched: string[] = [];
      for (const fullKey of fullKeys) {
        if (fullKey.startsWith(prefix)) {
          matched.push(fullKey.slice(prefix.length));
        }
      }
      if (matched.length > 0) {
        listener(matched);
      }
    }
  }

  private discardKey(fullKey: string): void {
    this.invalidationEpoch += 1;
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

  private recordL1Hit(label: string, value: T | null): void {
    if (value === null) this.metrics?.recordNegativeHit(label);
    else this.metrics?.recordHit(label);
  }

  private setL1(
    label: string,
    fullKey: string,
    value: T | null,
    ttlMs: number,
  ): void {
    if (this.l1.has(fullKey)) this.l1.delete(fullKey);
    while (this.l1.size >= this.l1MaxSize) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey === undefined) break;
      this.l1.delete(oldestKey);
      this.metrics?.recordEviction(label);
    }
    this.l1.set(fullKey, {
      value,
      expiresAt: Date.now() + Math.min(ttlMs, this.l1MaxTtlMs),
    });
  }

  private resolvePttlValue(
    pttl: unknown,
    fallbackTtlMs: number,
  ): number | null {
    if (typeof pttl !== "number" || pttl === -1) return fallbackTtlMs;
    if (pttl <= 0) return null;
    return Math.min(pttl, this.l1MaxTtlMs);
  }

  private async resolveRemainingTtl(
    fullKey: string,
    fallbackTtlMs: number,
  ): Promise<number | null> {
    if (!this.redis.pttl) return fallbackTtlMs;
    const pttl = await this.circuitBreaker.execute(
      "pttl",
      () => this.redis.pttl!(fullKey),
      -1,
    );
    return this.resolvePttlValue(pttl, fallbackTtlMs);
  }

  private async resolveRemainingTtls(
    fullKeys: readonly string[],
    fallbackTtlMsList: readonly number[],
  ): Promise<(number | null)[]> {
    if (fullKeys.length === 0) return [];

    if (this.redis.pipeline) {
      const pipe = this.redis.pipeline();
      if (typeof pipe.pttl === "function") {
        for (const fullKey of fullKeys) {
          pipe.pttl(fullKey);
        }
        const raw = await this.circuitBreaker.execute(
          "pttl",
          () => pipe.exec(),
          null,
        );
        if (Array.isArray(raw) && raw.length === fullKeys.length) {
          return raw.map((entry, i) => {
            const fallback = fallbackTtlMsList[i]!;
            if (Array.isArray(entry)) {
              return entry[0]
                ? fallback
                : this.resolvePttlValue(entry[1], fallback);
            }
            return this.resolvePttlValue(entry, fallback);
          });
        }
      }
    }

    if (!this.redis.pttl) return [...fallbackTtlMsList];

    return Promise.all(
      fullKeys.map((fullKey, i) =>
        this.resolveRemainingTtl(fullKey, fallbackTtlMsList[i]!),
      ),
    );
  }

  async get(prefix: string, label: string, key: string): Promise<T | null> {
    const fullKey = `${prefix}${key}`;

    const cached = this.getL1(fullKey);
    if (cached) {
      this.recordL1Hit(label, cached.value);
      return cached.value;
    }

    const epoch = this.invalidationEpoch;
    const redisValue = await this.circuitBreaker.execute(
      "get",
      () => this.redis.get(fullKey),
      null,
    );
    if (redisValue === null) {
      this.metrics?.recordMiss(label);
      return null;
    }

    try {
      const decoded = this.codec.decode(redisValue);
      const fallbackTtlMs =
        decoded === null ? this.defaultNegativeTtlMs : this.defaultTtlMs;
      const ttlMs =
        this.invalidationEpoch === epoch
          ? await this.resolveRemainingTtl(fullKey, fallbackTtlMs)
          : null;
      if (ttlMs !== null && this.invalidationEpoch === epoch) {
        this.setL1(label, fullKey, decoded, ttlMs);
      }
      this.recordL1Hit(label, decoded);
      return decoded;
    } catch {
      this.metrics?.recordMiss(label);
      return null;
    }
  }

  async has(prefix: string, label: string, key: string): Promise<boolean> {
    return (await this.get(prefix, label, key)) !== null;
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
      this.recordL1Hit(label, cached.value);
      return cached.value;
    }

    const existingFlight = this.flights.get(fullKey);
    if (existingFlight) return existingFlight.promise;

    this.metrics?.recordMiss(label);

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
    if (this.redis.eval) {
      await this.redis.eval(DELETE_IF_VALUE_SCRIPT, 1, fullKey, encoded);
      return;
    }

    const current = await this.redis.get(fullKey);
    if (current === encoded) await this.redis.del(fullKey);
  }

  private async runFlight(
    label: string,
    fullKey: string,
    ttlMs: number,
    loader: () => Promise<T | null>,
    negativeTtlMs: number,
    generation: number,
  ): Promise<T | null> {
    const startedAt = Date.now();
    try {
      const epoch = this.invalidationEpoch;
      const redisValue = await this.circuitBreaker.execute(
        "get",
        () => this.redis.get(fullKey),
        null,
      );
      if (redisValue !== null) {
        try {
          const decoded = this.codec.decode(redisValue);
          const fallbackTtlMs = decoded === null ? negativeTtlMs : ttlMs;
          const remainingTtlMs =
            this.invalidationEpoch === epoch &&
            (this.loadGenerations.get(fullKey) ?? 0) === generation
              ? await this.resolveRemainingTtl(fullKey, fallbackTtlMs)
              : null;
          if (
            remainingTtlMs !== null &&
            this.invalidationEpoch === epoch &&
            (this.loadGenerations.get(fullKey) ?? 0) === generation
          ) {
            this.setL1(label, fullKey, decoded, remainingTtlMs);
          }
          this.recordL1Hit(label, decoded);
          return decoded;
        } catch {
          // ignore corrupted Redis value and proceed to reload
        }
      }

      const value = await loader();
      if ((this.loadGenerations.get(fullKey) ?? 0) !== generation) {
        this.metrics?.recordStaleWrite(label);
        return value;
      }

      const encoded =
        value === null ? this.codec.encodeNull() : this.codec.encode(value);
      const writeTtlMs = value === null ? negativeTtlMs : ttlMs;
      await this.circuitBreaker.execute(
        "set",
        () => this.redis.set(fullKey, encoded, "PX", applyJitter(writeTtlMs)),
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
      this.metrics?.recordFillDuration(label, Date.now() - startedAt);
      return value;
    } finally {
      const current = this.flights.get(fullKey);
      if (current?.generation === generation) {
        this.flights.delete(fullKey);
      }
      if (this.loadGenerations.get(fullKey) === generation) {
        this.loadGenerations.delete(fullKey);
      }
    }
  }

  async getMany(
    prefix: string,
    label: string,
    keys: readonly string[],
  ): Promise<Map<string, T | null>> {
    const result = new Map<string, T | null>();
    if (keys.length === 0) return result;

    const uniqueKeys = [...new Set(keys)];
    const fullKeys = uniqueKeys.map((key) => `${prefix}${key}`);
    const missingIndexes: number[] = [];

    for (let i = 0; i < uniqueKeys.length; i++) {
      const key = uniqueKeys[i]!;
      const cached = this.getL1(fullKeys[i]!);
      if (cached) {
        result.set(key, cached.value);
        this.recordL1Hit(label, cached.value);
      } else {
        missingIndexes.push(i);
        result.set(key, null);
      }
    }

    if (missingIndexes.length === 0) return result;

    const epoch = this.invalidationEpoch;
    const redisValues = await this.circuitBreaker.execute(
      "mget",
      () => this.redis.mget(...missingIndexes.map((index) => fullKeys[index]!)),
      [],
    );

    const hitsToHydrate: Array<{
      fullKey: string;
      decoded: T | null;
      fallbackTtlMs: number;
    }> = [];

    for (let i = 0; i < missingIndexes.length; i++) {
      const keyIndex = missingIndexes[i]!;
      const key = uniqueKeys[keyIndex]!;
      const redisValue = redisValues[i];
      if (redisValue === null || redisValue === undefined) {
        this.metrics?.recordMiss(label);
        result.set(key, null);
        continue;
      }
      try {
        const decoded = this.codec.decode(redisValue);
        const fallbackTtlMs =
          decoded === null ? this.defaultNegativeTtlMs : this.defaultTtlMs;
        hitsToHydrate.push({
          fullKey: fullKeys[keyIndex]!,
          decoded,
          fallbackTtlMs,
        });
        result.set(key, decoded);
        this.recordL1Hit(label, decoded);
      } catch {
        this.metrics?.recordMiss(label);
        result.set(key, null);
      }
    }

    if (hitsToHydrate.length > 0 && this.invalidationEpoch === epoch) {
      const ttls = await this.resolveRemainingTtls(
        hitsToHydrate.map((h) => h.fullKey),
        hitsToHydrate.map((h) => h.fallbackTtlMs),
      );
      if (this.invalidationEpoch === epoch) {
        for (let i = 0; i < hitsToHydrate.length; i++) {
          const ttlMs = ttls[i];
          if (ttlMs !== null && ttlMs !== undefined) {
            const hit = hitsToHydrate[i]!;
            this.setL1(label, hit.fullKey, hit.decoded, ttlMs);
          }
        }
      }
    }

    return result;
  }

  async getManyOrLoad(
    prefix: string,
    label: string,
    keys: readonly string[],
    ttlMs: number,
    batchLoader: (
      missingKeys: readonly string[],
    ) => Promise<Record<string, T> | Map<string, T>>,
  ): Promise<Record<string, T | null>> {
    const output: Record<string, T | null> = {};
    if (keys.length === 0) return output;

    const current = await this.getMany(prefix, label, keys);
    const missingKeys: string[] = [];
    const seenMissing = new Set<string>();

    for (const key of keys) {
      const value = current.get(key) ?? null;
      output[key] = value;
      if (value === null && !seenMissing.has(key)) {
        seenMissing.add(key);
        missingKeys.push(key);
      }
    }

    if (missingKeys.length === 0) return output;

    const flightsToAwait: Array<{ key: string; promise: Promise<T | null> }> =
      [];
    const keysToLoad: string[] = [];
    const ownFlights: Array<{
      key: string;
      fullKey: string;
      generation: number;
      resolve: (value: T | null) => void;
      reject: (error: unknown) => void;
    }> = [];

    for (const key of missingKeys) {
      const fullKey = `${prefix}${key}`;
      const existingFlight = this.flights.get(fullKey);
      if (existingFlight) {
        flightsToAwait.push({ key, promise: existingFlight.promise });
        continue;
      }

      const generation = (this.loadGenerations.get(fullKey) ?? 0) + 1;
      let resolve!: (value: T | null) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T | null>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      this.flights.set(fullKey, { promise, generation });
      this.loadGenerations.set(fullKey, generation);
      keysToLoad.push(key);
      ownFlights.push({ key, fullKey, generation, resolve, reject });
    }

    if (keysToLoad.length > 0) {
      const epoch = this.invalidationEpoch;
      try {
        const loaded = await batchLoader(keysToLoad);
        const epochValid = this.invalidationEpoch === epoch;
        const toWrite: CacheSetEntry<T>[] = [];
        const resolvedValues = new Map<string, T | null>();

        for (const flight of ownFlights) {
          const raw =
            loaded instanceof Map
              ? loaded.get(flight.key)
              : Object.hasOwn(loaded, flight.key)
                ? loaded[flight.key]
                : undefined;
          const value = raw !== undefined ? (raw ?? null) : null;
          output[flight.key] = value;
          resolvedValues.set(flight.key, value);

          if (
            raw !== undefined &&
            value !== null &&
            epochValid &&
            (this.loadGenerations.get(flight.fullKey) ?? 0) ===
              flight.generation
          ) {
            toWrite.push({ key: flight.key, value, ttlMs });
          }
        }

        if (!epochValid && ownFlights.length > 0) {
          this.metrics?.recordStaleWrite(label);
        }

        if (toWrite.length > 0) {
          await this.setMany(prefix, label, toWrite, ttlMs);
        }

        for (const flight of ownFlights) {
          flight.resolve(resolvedValues.get(flight.key) ?? null);
        }
      } catch (error) {
        for (const flight of ownFlights) {
          flight.reject(error);
        }
        throw error;
      } finally {
        for (const flight of ownFlights) {
          const active = this.flights.get(flight.fullKey);
          if (active?.generation === flight.generation) {
            this.flights.delete(flight.fullKey);
          }
          if (this.loadGenerations.get(flight.fullKey) === flight.generation) {
            this.loadGenerations.delete(flight.fullKey);
          }
        }
      }
    }

    if (flightsToAwait.length > 0) {
      const awaited = await Promise.all(
        flightsToAwait.map(async ({ key, promise }) => ({
          key,
          value: await promise,
        })),
      );
      for (const { key, value } of awaited) {
        output[key] = value;
      }
    }

    return output;
  }

  async set(
    prefix: string,
    label: string,
    key: string,
    value: T,
    ttlMs: number,
  ): Promise<void> {
    const fullKey = `${prefix}${key}`;

    this.discardKey(fullKey);
    const epoch = this.invalidationEpoch;
    const encoded = this.codec.encode(value);
    await this.circuitBreaker.execute(
      "set",
      () => this.redis.set(fullKey, encoded, "PX", applyJitter(ttlMs)),
      undefined,
    );
    const shouldHydrateL1 = this.invalidationEpoch === epoch;
    await this.invalidation
      .invalidate(label, [fullKey])
      .catch((error: unknown) => {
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

  async setMany(
    prefix: string,
    label: string,
    entries: readonly CacheSetEntry<T>[],
    defaultTtlMs?: number,
  ): Promise<void> {
    if (entries.length === 0) return;

    const prepared = entries.map((entry) => {
      const fullKey = `${prefix}${entry.key}`;
      const ttlMs = entry.ttlMs ?? defaultTtlMs ?? this.defaultTtlMs;
      this.discardKey(fullKey);
      return {
        fullKey,
        value: entry.value,
        encoded: this.codec.encode(entry.value),
        ttlMs,
      };
    });
    const epoch = this.invalidationEpoch;

    await this.circuitBreaker.execute(
      "setMany",
      async () => {
        if (this.redis.pipeline) {
          const pipe = this.redis.pipeline();
          for (const item of prepared) {
            pipe.set(item.fullKey, item.encoded, "PX", applyJitter(item.ttlMs));
          }
          await pipe.exec();
          return;
        }
        await Promise.all(
          prepared.map((item) =>
            this.redis.set(
              item.fullKey,
              item.encoded,
              "PX",
              applyJitter(item.ttlMs),
            ),
          ),
        );
      },
      undefined,
    );

    const shouldHydrateL1 = this.invalidationEpoch === epoch;
    const fullKeys = prepared.map((item) => item.fullKey);
    await this.invalidation
      .invalidate(label, fullKeys)
      .catch((error: unknown) => {
        logger.warn("cache invalidation publish failed", {
          keys: fullKeys,
          error,
        });
      });

    if (shouldHydrateL1) {
      for (const item of prepared) {
        this.setL1(label, item.fullKey, item.value, item.ttlMs);
      }
    }
    for (const _item of prepared) {
      this.metrics?.recordWrite(label);
    }
  }

  async delete(
    prefix: string,
    label: string,
    ...keys: string[]
  ): Promise<void> {
    const fullKeys = keys.map((key) => `${prefix}${key}`);
    for (const fullKey of fullKeys) this.discardKey(fullKey);

    if (fullKeys.length > 0) {
      await this.circuitBreaker.execute(
        "del",
        () => this.redis.del(...fullKeys),
        undefined,
      );
      await this.invalidation
        .invalidate(label, fullKeys)
        .catch((error: unknown) => {
          logger.warn("cache invalidation publish failed", {
            keys: fullKeys,
            error,
          });
        });
    }

    this.metrics?.recordInvalidation(label);
  }

  async clear(prefix: string, label: string): Promise<void> {
    this.invalidationEpoch += 1;
    const clearedL1Keys: string[] = [];
    for (const fullKey of this.l1.keys()) {
      if (fullKey.startsWith(prefix)) {
        this.l1.delete(fullKey);
        clearedL1Keys.push(fullKey);
      }
    }
    for (const fullKey of this.flights.keys()) {
      if (fullKey.startsWith(prefix)) {
        this.markDiscarded(fullKey);
      }
    }

    const clearedRedisKeys: string[] = [];
    if (this.redis.scan) {
      const pattern = `${prefix}*`;
      await this.circuitBreaker.execute(
        "clear",
        async () => {
          let cursor = "0";
          do {
            const [nextCursor, keys] = await this.redis.scan!(
              cursor,
              "MATCH",
              pattern,
              "COUNT",
              100,
            );
            cursor = nextCursor;
            if (keys.length > 0) {
              await this.redis.del(...keys);
              clearedRedisKeys.push(...keys);
            }
          } while (cursor !== "0");
        },
        undefined,
      );
    }

    const invalidatedKeys =
      clearedRedisKeys.length > 0 ? clearedRedisKeys : clearedL1Keys;
    if (invalidatedKeys.length > 0) {
      await this.invalidation
        .invalidate(label, invalidatedKeys)
        .catch((error: unknown) => {
          logger.warn("cache invalidation publish failed", {
            keys: invalidatedKeys,
            error,
          });
        });
    }

    this.metrics?.recordInvalidation(label);
  }
}

class NamespacedCacheView<T> implements NamespacedCache<T> {
  constructor(
    private readonly core: CacheCore<T>,
    private readonly namespacePrefix: string,
    private readonly label: string,
  ) {}

  protected get l1(): Map<string, L1Entry<T>> {
    return this.core.l1;
  }

  protected get flights(): Map<string, LoadFlight<T>> {
    return this.core.flights;
  }

  namespace(name: string): NamespacedCache<T> {
    const normalized = normalizeNamespace(name);
    return new NamespacedCacheView<T>(
      this.core,
      `${this.namespacePrefix}${normalized}:`,
      `${this.namespacePrefix}${normalized}`,
    );
  }

  get<V = T>(key: string): Promise<V | null> {
    return this.core.get(
      this.namespacePrefix,
      this.label,
      key,
    ) as Promise<V | null>;
  }

  has(key: string): Promise<boolean> {
    return this.core.has(this.namespacePrefix, this.label, key);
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

  getMany<V = T>(keys: readonly string[]): Promise<Map<string, V | null>> {
    return this.core.getMany(
      this.namespacePrefix,
      this.label,
      keys,
    ) as unknown as Promise<Map<string, V | null>>;
  }

  getManyOrLoad<V = T>(
    keys: readonly string[],
    ttlMs: number,
    batchLoader: (
      missingKeys: readonly string[],
    ) => Promise<Record<string, V> | Map<string, V>>,
  ): Promise<Record<string, V | null>> {
    return this.core.getManyOrLoad(
      this.namespacePrefix,
      this.label,
      keys,
      ttlMs,
      batchLoader as unknown as (
        missingKeys: readonly string[],
      ) => Promise<Record<string, T> | Map<string, T>>,
    ) as unknown as Promise<Record<string, V | null>>;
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

  setMany<V = T>(
    entries: readonly CacheSetEntry<V>[],
    defaultTtlMs?: number,
  ): Promise<void> {
    return this.core.setMany(
      this.namespacePrefix,
      this.label,
      entries as unknown as readonly CacheSetEntry<T>[],
      defaultTtlMs,
    );
  }

  delete(...keys: string[]): Promise<void> {
    return this.core.delete(this.namespacePrefix, this.label, ...keys);
  }

  clear(): Promise<void> {
    return this.core.clear(this.namespacePrefix, this.label);
  }

  onInvalidate(listener: (keys: readonly string[]) => void): () => void {
    return this.core.onInvalidate(this.namespacePrefix, listener);
  }
}

export class Cache<T = unknown> extends NamespacedCacheView<T> {
  constructor(options: CacheOptions) {
    super(new CacheCore<T>(options), "", "default");
  }
}

export function createCache<T>(options: CacheOptions): Cache<T> {
  return new Cache<T>(options);
}
