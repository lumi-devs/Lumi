import { withKeyLock } from "./lock.js";
import type { ModuleServices } from "./types.js";

export interface ScopedDataAccessor {
  get<T>(key: string, defaultValue?: T): Promise<T | null>;
  getMany<T>(keys: readonly string[]): Promise<Map<string, T | null>>;
  getOrDefault<T>(key: string, defaultValue: T): Promise<T>;
  set<T>(key: string, value: T, options?: { ttlMs?: number }): Promise<void>;
  delete(key: string): Promise<boolean>;
  incr(
    key: string,
    delta?: number,
    options?: { ttlMs?: number },
  ): Promise<number>;
  incrBounded(
    key: string,
    delta: number,
    options: { min?: number; max?: number; ttlMs?: number },
  ): Promise<{ ok: boolean; value: number }>;
  take<T>(key: string): Promise<T | null>;
  takeIf<T>(key: string, predicate: (value: T) => boolean): Promise<T | null>;
  list<T>(
    prefix?: string,
    limit?: number,
  ): Promise<Array<{ key: string; value: T }>>;
  clear(): Promise<number>;
  withLock<T>(key: string, fn: () => Promise<T>, ttlMs?: number): Promise<T>;
}

export interface TypedDataStore<S extends Record<string, unknown>> {
  get<K extends keyof S & string>(key: K): Promise<S[K]>;
  set<K extends keyof S & string>(
    key: K,
    value: S[K],
    options?: { ttlMs?: number },
  ): Promise<void>;
  delete<K extends keyof S & string>(key: K): Promise<boolean>;
  update<K extends keyof S & string>(
    key: K,
    updater: (current: S[K]) => S[K] | Promise<S[K]>,
    options?: { ttlMs?: number },
  ): Promise<S[K]>;
  getAll(): Promise<S>;
  reset<K extends keyof S & string>(key: K): Promise<void>;
  clear(): Promise<number>;
}

export interface ScopedDataStore {
  guild(guildId: string): ScopedDataAccessor;
  user(userId: string): ScopedDataAccessor;
  member(guildId: string, userId: string): ScopedDataAccessor;
  channel(guildId: string, channelId: string): ScopedDataAccessor;
  role(guildId: string, roleId: string): ScopedDataAccessor;
  global(): ScopedDataAccessor;
  custom(namespace: string, ...ids: string[]): ScopedDataAccessor;
  defineSchema<S extends Record<string, unknown>>(
    scope: ScopedDataAccessor,
    defaults: S,
  ): TypedDataStore<S>;
}

export interface UnderlyingDataHelper {
  get<T>(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
  ): Promise<T | null>;
  getMany?<T>(
    guildId: string,
    moduleName: string,
    targetId: string,
    keys: readonly string[],
  ): Promise<Record<string, T | null>>;
  set<T>(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
    value: T,
    options?: { ttlMs?: number },
  ): Promise<void>;
  delete(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
  ): Promise<number | boolean>;
  incr?(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
    delta?: number,
    options?: { ttlMs?: number },
  ): Promise<number>;
  incrBounded?(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
    delta: number,
    options: { min?: number; max?: number; ttlMs?: number },
  ): Promise<{ ok: boolean; value: number }>;
  take?<T>(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
  ): Promise<T | null>;
  takeIf?<T>(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
    predicate: (value: T) => boolean,
  ): Promise<T | null>;
  list?<T>(query: {
    guildId?: string;
    moduleName: string;
    targetId?: string;
    key?: string;
    prefix?: string;
    limit?: number;
  }): Promise<Array<{ key: string; value: T }>>;
  deleteTarget?(
    guildId: string,
    moduleName: string,
    targetId: string,
  ): Promise<number>;
}

export type ScopedDataLockFn = <T>(
  key: string,
  fn: () => Promise<T>,
  ttlMs?: number,
) => Promise<T>;

export interface ScopedDataOptions {
  services?: ModuleServices;
  lock?: ScopedDataLockFn;
}

function encodeSegments(segments: readonly string[]): string {
  return segments.map((s) => `${s.length}:${s}`).join(":");
}

function isModuleServices(
  value: ScopedDataOptions | ModuleServices | undefined,
): value is ModuleServices {
  return Boolean(
    value && typeof value === "object" && "helpers" in value && value.helpers,
  );
}

/**
 * Wraps a `ScopedDataAccessor` with a Redbot `Config`-style typed schema and
 * default values.
 */
export function createTypedStore<S extends Record<string, unknown>>(
  accessor: ScopedDataAccessor,
  defaults: S,
): TypedDataStore<S> {
  return {
    async get<K extends keyof S & string>(key: K): Promise<S[K]> {
      return accessor.getOrDefault(key, defaults[key]);
    },
    async set<K extends keyof S & string>(
      key: K,
      value: S[K],
      options?: { ttlMs?: number },
    ): Promise<void> {
      await accessor.set(key, value, options);
    },
    async delete<K extends keyof S & string>(key: K): Promise<boolean> {
      return accessor.delete(key);
    },
    async update<K extends keyof S & string>(
      key: K,
      updater: (current: S[K]) => S[K] | Promise<S[K]>,
      options?: { ttlMs?: number },
    ): Promise<S[K]> {
      return accessor.withLock(`schema:${key}`, async () => {
        const current = await accessor.getOrDefault(key, defaults[key]);
        const next = await updater(current);
        await accessor.set(key, next, options);
        return next;
      });
    },
    async getAll(): Promise<S> {
      const entries = await accessor.list<unknown>();
      const byKey = new Map(entries.map((entry) => [entry.key, entry.value]));
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(defaults)) {
        const val = byKey.get(key);
        result[key] = val !== undefined ? val : defaults[key];
      }
      return result as S;
    },
    async reset<K extends keyof S & string>(key: K): Promise<void> {
      await accessor.delete(key);
    },
    async clear(): Promise<number> {
      return accessor.clear();
    },
  };
}

export function createScopedDataStore(
  helper: UnderlyingDataHelper,
  moduleName: string,
  options?: ScopedDataOptions | ModuleServices,
): ScopedDataStore {
  const services = isModuleServices(options) ? options : options?.services;
  const customLock = isModuleServices(options) ? undefined : options?.lock;

  const accessor = (guildId: string, targetId: string): ScopedDataAccessor => {
    const self: ScopedDataAccessor = {
      async get<T>(key: string, defaultValue?: T): Promise<T | null> {
        const val = await helper.get<T>(guildId, moduleName, targetId, key);
        return val ?? (defaultValue !== undefined ? defaultValue : null);
      },

      async getMany<T>(
        keys: readonly string[],
      ): Promise<Map<string, T | null>> {
        if (keys.length === 0) return new Map();
        if (!helper.getMany) {
          throw new Error("UnderlyingDataHelper.getMany is not implemented");
        }
        const res = await helper.getMany<T>(
          guildId,
          moduleName,
          targetId,
          keys,
        );
        const out = new Map<string, T | null>();
        for (const k of keys) {
          out.set(k, Object.hasOwn(res, k) ? (res[k] ?? null) : null);
        }
        return out;
      },

      async getOrDefault<T>(key: string, defaultValue: T): Promise<T> {
        const val = await helper.get<T>(guildId, moduleName, targetId, key);
        return val ?? defaultValue;
      },

      async set<T>(
        key: string,
        value: T,
        setOptions?: { ttlMs?: number },
      ): Promise<void> {
        await helper.set(guildId, moduleName, targetId, key, value, setOptions);
      },

      async delete(key: string): Promise<boolean> {
        const res = await helper.delete(guildId, moduleName, targetId, key);
        return typeof res === "number" ? res > 0 : Boolean(res);
      },

      async incr(
        key: string,
        delta = 1,
        incrOptions?: { ttlMs?: number },
      ): Promise<number> {
        if (!helper.incr) {
          throw new Error("UnderlyingDataHelper.incr is not implemented");
        }
        return helper.incr(
          guildId,
          moduleName,
          targetId,
          key,
          delta,
          incrOptions,
        );
      },

      async incrBounded(
        key: string,
        delta: number,
        bounds: { min?: number; max?: number; ttlMs?: number },
      ): Promise<{ ok: boolean; value: number }> {
        if (!helper.incrBounded) {
          throw new Error(
            "UnderlyingDataHelper.incrBounded is not implemented",
          );
        }
        return helper.incrBounded(
          guildId,
          moduleName,
          targetId,
          key,
          delta,
          bounds,
        );
      },

      async take<T>(key: string): Promise<T | null> {
        if (!helper.take) {
          throw new Error("UnderlyingDataHelper.take is not implemented");
        }
        return helper.take<T>(guildId, moduleName, targetId, key);
      },

      async takeIf<T>(
        key: string,
        predicate: (value: T) => boolean,
      ): Promise<T | null> {
        if (!helper.takeIf) {
          throw new Error("UnderlyingDataHelper.takeIf is not implemented");
        }
        return helper.takeIf<T>(guildId, moduleName, targetId, key, predicate);
      },

      async list<T>(
        prefix?: string,
        limit?: number,
      ): Promise<Array<{ key: string; value: T }>> {
        if (!helper.list) {
          throw new Error("UnderlyingDataHelper.list is not implemented");
        }
        const rows = await helper.list<T>({
          guildId,
          moduleName,
          targetId,
          ...(prefix !== undefined ? { prefix } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
        return rows.map((row) => ({ key: row.key, value: row.value }));
      },

      async clear(): Promise<number> {
        if (!helper.deleteTarget) {
          throw new Error(
            "UnderlyingDataHelper.deleteTarget is not implemented",
          );
        }
        return helper.deleteTarget(guildId, moduleName, targetId);
      },

      async withLock<T>(
        key: string,
        fn: () => Promise<T>,
        ttlMs?: number,
      ): Promise<T> {
        const lockKey = `module-data-lock:${encodeSegments([moduleName, guildId, targetId, key])}`;
        if (customLock) {
          return customLock(lockKey, fn, ttlMs);
        }
        return withKeyLock(
          services as ModuleServices,
          lockKey,
          fn,
          ttlMs !== undefined ? { lockTtlMs: ttlMs } : undefined,
        );
      },
    };
    return self;
  };

  return {
    guild: (guildId: string) => accessor(guildId, "guild"),
    user: (userId: string) => accessor("global", `user:${userId}`),
    member: (guildId: string, userId: string) => accessor(guildId, userId),
    channel: (guildId: string, channelId: string) =>
      accessor(guildId, `channel:${channelId}`),
    role: (guildId: string, roleId: string) =>
      accessor(guildId, `role:${roleId}`),
    global: () => accessor("global", "global"),
    custom: (namespace: string, ...ids: string[]) =>
      accessor("custom", encodeSegments([namespace, ...ids])),
    defineSchema: <S extends Record<string, unknown>>(
      scope: ScopedDataAccessor,
      defaults: S,
    ) => createTypedStore(scope, defaults),
  };
}
