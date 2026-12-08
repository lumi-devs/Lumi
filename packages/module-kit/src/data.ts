import type {
  ScopedDataAccessor,
  ScopedDataListOptions,
  ScopedDataListPage,
  ScopedDataStore,
  TypedDataStore,
} from "@lumi/module-contracts";
import { withKeyLock } from "./lock.js";
import type { ModuleServices } from "./types.js";

export type {
  ScopedDataAccessor,
  ScopedDataListOptions,
  ScopedDataListPage,
  ScopedDataStore,
  TypedDataStore,
} from "@lumi/module-contracts";

export interface UnderlyingDataHelper {
  get<T>(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
  ): Promise<T | null>;
  getMany?<T>(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    keys: readonly string[],
  ): Promise<Record<string, T | null>>;
  set<T>(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
    value: T,
    options?: { ttlMs?: number },
  ): Promise<void>;
  delete(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
  ): Promise<number | boolean>;
  incr?(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
    delta?: number,
    options?: { ttlMs?: number },
  ): Promise<number>;
  incrBounded?(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
    delta: number,
    options: { min?: number; max?: number; ttlMs?: number },
  ): Promise<{ ok: boolean; value: number }>;
  take?<T>(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
  ): Promise<T | null>;
  takeIf?<T>(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
    predicate: (value: T) => boolean,
  ): Promise<T | null>;
  list?<T>(query: {
    guildId?: string | null;
    moduleName: string;
    targetId?: string;
    key?: string;
    prefix?: string;
    after?: { id: string };
    limit?: number;
  }): Promise<{
    rows: Array<{ id: string; key: string; value: T }>;
    hasMore: boolean;
  }>;
  deleteTarget?(
    guildId: string | null,
    moduleName: string,
    targetId: string,
  ): Promise<number>;
}

function encodeSegments(segments: readonly string[]): string {
  return segments.map((s) => `${s.length}:${s}`).join(":");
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
      const result: Record<string, unknown> = { ...defaults };
      let after: string | undefined;
      for (;;) {
        const page = await accessor.list<unknown>(
          after !== undefined ? { after } : undefined,
        );
        for (const row of page.rows) {
          if (Object.hasOwn(defaults, row.key)) {
            result[row.key] = row.value;
          }
        }
        const next = page.rows.at(-1)?.id;
        if (!page.hasMore || next === undefined) break;
        after = next;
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
  services: ModuleServices,
): ScopedDataStore {
  const accessor = (
    guildId: string | null,
    targetId: string,
  ): ScopedDataAccessor => {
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
        listOptions?: ScopedDataListOptions,
      ): Promise<ScopedDataListPage<T>> {
        if (!helper.list) {
          throw new Error("UnderlyingDataHelper.list is not implemented");
        }
        const page = await helper.list<T>({
          guildId,
          moduleName,
          targetId,
          ...(listOptions?.prefix !== undefined
            ? { prefix: listOptions.prefix }
            : {}),
          ...(listOptions?.limit !== undefined
            ? { limit: listOptions.limit }
            : {}),
          ...(listOptions?.after !== undefined
            ? { after: { id: listOptions.after } }
            : {}),
        });
        return {
          hasMore: page.hasMore,
          rows: page.rows.map((row) => ({
            id: row.id,
            key: row.key,
            value: row.value,
          })),
        };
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
        const lockKey = `module-data-lock:${encodeSegments([moduleName, guildId ?? "", targetId, key])}`;
        return withKeyLock(
          services,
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
    user: (userId: string) => accessor(null, `user:${userId}`),
    member: (guildId: string, userId: string) => accessor(guildId, userId),
    channel: (guildId: string, channelId: string) =>
      accessor(guildId, `channel:${channelId}`),
    role: (guildId: string, roleId: string) =>
      accessor(guildId, `role:${roleId}`),
    global: () => accessor(null, "global"),
    custom: (namespace: string, ...ids: string[]) =>
      accessor(null, `custom:${encodeSegments([namespace, ...ids])}`),
    defineSchema: <S extends Record<string, unknown>>(
      scope: ScopedDataAccessor,
      defaults: S,
    ) => createTypedStore(scope, defaults),
  };
}
