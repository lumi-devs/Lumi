import type { NamespacedCache } from "@lumi/cache";
import type { CacheFacade, DbHelpers } from "@lumi/db";
import type { Logger } from "@lumi/foundation";
import type { PermitRepository } from "@lumi/permits";
import type { DistributedScheduler } from "@lumi/scheduler";
import type * as Ui from "@lumi/ui";
import { type Client, PermissionFlagsBits } from "discord.js";
import { createScopedDataStore, type UnderlyingDataHelper } from "./data.js";
import type {
  ModuleConfigAccess,
  ModuleConfigService,
  ModuleRegistryAccess,
  ModuleServices,
} from "./types.js";

interface StoredEntry<T> {
  value: T;
  expiresAt: number | null;
}

function isExpired(entry: { expiresAt: number | null }): boolean {
  return entry.expiresAt !== null && entry.expiresAt <= Date.now();
}

export interface MockModuleDataHelper extends UnderlyingDataHelper {
  deleteModule(guildId: string, moduleName: string): Promise<number>;
  deleteForUser(moduleName: string, userId: string): Promise<number>;
  deleteForGuildUser(
    guildId: string,
    moduleName: string,
    userId: string,
  ): Promise<number>;
}

function createInMemoryModuleData(): MockModuleDataHelper {
  const store = new Map<string, StoredEntry<unknown>>();
  const keyOf = (g: string, m: string, t: string, k: string) =>
    `${g}\0${m}\0${t}\0${k}`;

  function getEntry(fullKey: string): StoredEntry<unknown> | undefined {
    const entry = store.get(fullKey);
    if (!entry) return undefined;
    if (isExpired(entry)) {
      store.delete(fullKey);
      return undefined;
    }
    return entry;
  }

  return {
    async get<T>(g: string, m: string, t: string, k: string) {
      const entry = getEntry(keyOf(g, m, t, k));
      return entry ? (entry.value as T) : null;
    },

    async getMany<T>(
      g: string,
      m: string,
      t: string,
      keys: readonly string[],
    ): Promise<Record<string, T | null>> {
      const result: Record<string, T | null> = {};
      for (const k of keys) {
        const entry = getEntry(keyOf(g, m, t, k));
        result[k] = entry ? (entry.value as T) : null;
      }
      return result;
    },

    async set<T>(
      g: string,
      m: string,
      t: string,
      k: string,
      v: T,
      options?: { ttlMs?: number },
    ) {
      const expiresAt =
        options?.ttlMs !== undefined ? Date.now() + options.ttlMs : null;
      store.set(keyOf(g, m, t, k), { value: v, expiresAt });
    },

    async delete(g: string, m: string, t: string, k: string) {
      return store.delete(keyOf(g, m, t, k)) ? 1 : 0;
    },

    async incr(
      g: string,
      m: string,
      t: string,
      k: string,
      delta = 1,
      options?: { ttlMs?: number },
    ) {
      const full = keyOf(g, m, t, k);
      const existing = getEntry(full);
      const base =
        existing && typeof existing.value === "number" ? existing.value : 0;
      const next = base + Math.trunc(delta);
      const expiresAt =
        options?.ttlMs !== undefined
          ? Date.now() + options.ttlMs
          : (existing?.expiresAt ?? null);
      store.set(full, { value: next, expiresAt });
      return next;
    },

    async incrBounded(
      g: string,
      m: string,
      t: string,
      k: string,
      delta: number,
      bounds: { min?: number; max?: number; ttlMs?: number },
    ) {
      const full = keyOf(g, m, t, k);
      const existing = getEntry(full);
      const base =
        existing && typeof existing.value === "number" ? existing.value : 0;
      const next = base + Math.trunc(delta);
      if (bounds.min !== undefined && next < bounds.min) {
        return { ok: false, value: base };
      }
      if (bounds.max !== undefined && next > bounds.max) {
        return { ok: false, value: base };
      }
      const expiresAt =
        bounds.ttlMs !== undefined
          ? Date.now() + bounds.ttlMs
          : (existing?.expiresAt ?? null);
      store.set(full, { value: next, expiresAt });
      return { ok: true, value: next };
    },

    async take<T>(g: string, m: string, t: string, k: string) {
      const full = keyOf(g, m, t, k);
      const entry = getEntry(full);
      if (!entry) return null;
      store.delete(full);
      return entry.value as T;
    },

    async takeIf<T>(
      g: string,
      m: string,
      t: string,
      k: string,
      predicate: (value: T) => boolean,
    ) {
      const full = keyOf(g, m, t, k);
      const entry = getEntry(full);
      if (!entry) return null;
      const val = entry.value as T;
      if (!predicate(val)) return null;
      store.delete(full);
      return val;
    },

    async list<T>(query: {
      guildId?: string;
      moduleName: string;
      targetId?: string;
      key?: string;
      prefix?: string;
      limit?: number;
    }) {
      const results: Array<{ key: string; value: T }> = [];
      for (const [rawKey, entry] of [...store.entries()]) {
        if (isExpired(entry)) {
          store.delete(rawKey);
          continue;
        }
        const [g, m, t, k] = rawKey.split("\0") as [
          string,
          string,
          string,
          string,
        ];
        if (query.guildId !== undefined && g !== query.guildId) continue;
        if (m !== query.moduleName) continue;
        if (query.targetId !== undefined && t !== query.targetId) continue;
        if (query.key !== undefined && k !== query.key) continue;
        if (query.prefix !== undefined && !k.startsWith(query.prefix)) continue;
        results.push({ key: k, value: entry.value as T });
        if (query.limit !== undefined && results.length >= query.limit) break;
      }
      return results;
    },

    async deleteTarget(g: string, m: string, t: string) {
      let count = 0;
      for (const rawKey of [...store.keys()]) {
        const [rg, rm, rt] = rawKey.split("\0");
        if (rg === g && rm === m && rt === t) {
          store.delete(rawKey);
          count += 1;
        }
      }
      return count;
    },

    async deleteModule(g: string, m: string) {
      let count = 0;
      for (const rawKey of [...store.keys()]) {
        const [rg, rm] = rawKey.split("\0");
        if (rg === g && rm === m) {
          store.delete(rawKey);
          count += 1;
        }
      }
      return count;
    },

    async deleteForUser(m: string, userId: string) {
      let count = 0;
      for (const rawKey of [...store.keys()]) {
        const [, rm, rt] = rawKey.split("\0");
        if (rm === m && (rt === userId || rt === `user:${userId}`)) {
          store.delete(rawKey);
          count += 1;
        }
      }
      return count;
    },

    async deleteForGuildUser(g: string, m: string, userId: string) {
      let count = 0;
      for (const rawKey of [...store.keys()]) {
        const [rg, rm, rt] = rawKey.split("\0");
        if (
          rg === g &&
          rm === m &&
          (rt === userId || rt === `user:${userId}`)
        ) {
          store.delete(rawKey);
          count += 1;
        }
      }
      return count;
    },
  };
}

function createInMemoryNamespacedCache(): NamespacedCache<unknown> {
  const store = new Map<string, StoredEntry<unknown>>();
  const listeners = new Set<(keys: readonly string[]) => void>();

  function getEntry(key: string): StoredEntry<unknown> | undefined {
    const entry = store.get(key);
    if (!entry) return undefined;
    if (isExpired(entry)) {
      store.delete(key);
      return undefined;
    }
    return entry;
  }

  const cache: NamespacedCache<unknown> = {
    async get<V = unknown>(key: string): Promise<V | null> {
      const entry = getEntry(key);
      return entry ? (entry.value as V | null) : null;
    },
    async has(key) {
      return getEntry(key) !== undefined;
    },
    async getOrLoad<V = unknown>(
      key: string,
      ttlMs: number,
      loader: () => Promise<V | null>,
      options?: { negativeTtlMs?: number },
    ): Promise<V | null> {
      const entry = getEntry(key);
      if (entry !== undefined) return entry.value as V | null;
      const loaded = await loader();
      if (loaded !== null && loaded !== undefined) {
        await cache.set(key, loaded, ttlMs);
      } else if (options?.negativeTtlMs) {
        await cache.set(key, null, options.negativeTtlMs);
      }
      return loaded;
    },
    async getMany<V = unknown>(
      keys: readonly string[],
    ): Promise<Map<string, V | null>> {
      const result = new Map<string, V | null>();
      for (const key of keys) {
        const entry = getEntry(key);
        result.set(key, entry ? (entry.value as V | null) : null);
      }
      return result;
    },
    async getManyOrLoad<V = unknown>(
      keys: readonly string[],
      ttlMs: number,
      batchLoader: (
        missingKeys: readonly string[],
      ) => Promise<Record<string, V> | Map<string, V>>,
    ): Promise<Record<string, V | null>> {
      const result: Record<string, V | null> = {};
      const missing: string[] = [];
      for (const key of keys) {
        const entry = getEntry(key);
        if (entry !== undefined) {
          result[key] = entry.value as V | null;
        } else {
          missing.push(key);
        }
      }
      if (missing.length > 0) {
        const loaded = await batchLoader(missing);
        const entries =
          loaded instanceof Map ? [...loaded.entries()] : Object.entries(loaded);
        for (const [k, v] of entries) {
          result[k] = v;
          await cache.set(k, v, ttlMs);
        }
        for (const k of missing) {
          if (!(k in result)) {
            result[k] = null;
          }
        }
      }
      return result;
    },
    async set(key, value, ttlMs) {
      store.set(key, {
        value,
        expiresAt: ttlMs !== undefined ? Date.now() + Math.max(1, ttlMs) : null,
      });
    },
    async setMany(entries, defaultTtlMs = 60_000) {
      for (const entry of entries) {
        await cache.set(entry.key, entry.value, entry.ttlMs ?? defaultTtlMs);
      }
    },
    async delete(...keys) {
      for (const key of keys) {
        store.delete(key);
      }
      for (const listener of listeners) {
        listener(keys);
      }
    },
    async clear() {
      const keys = [...store.keys()];
      store.clear();
      for (const listener of listeners) {
        listener(keys);
      }
    },
    onInvalidate(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    namespace() {
      return cache;
    },
  };

  return cache;
}

function createInMemoryCacheFacade(): CacheFacade {
  const strings = new Map<string, StoredEntry<string>>();
  const sets = new Map<string, Set<string>>();
  const locks = new Map<string, { token: symbol; expiresAt: number }>();

  function getStringSync(key: string): string | null {
    const entry = strings.get(key);
    if (!entry) return null;
    if (isExpired(entry)) {
      strings.delete(key);
      return null;
    }
    return entry.value;
  }

  const facade: CacheFacade = {
    distributed: false,
    async get<T>(key: string) {
      const raw = getStringSync(key);
      if (raw === null) return null;
      return JSON.parse(raw) as T;
    },
    async getMany<T>(keys: readonly string[]) {
      const result = new Map<string, T | null>();
      for (const key of keys) {
        const raw = getStringSync(key);
        result.set(key, raw === null ? null : (JSON.parse(raw) as T));
      }
      return result;
    },
    async getString(key: string) {
      return getStringSync(key);
    },
    async set(key: string, value: unknown, ttlMs?: number) {
      await facade.setString(key, JSON.stringify(value), ttlMs);
    },
    async setString(key: string, value: string, ttlMs?: number) {
      strings.set(key, {
        value,
        expiresAt: ttlMs !== undefined ? Date.now() + ttlMs : null,
      });
    },
    async del(key: string) {
      strings.delete(key);
      sets.delete(key);
      locks.delete(key);
    },
    async getOrLoad<T>(
      key: string,
      ttlMs: number,
      loader: () => Promise<T | null | undefined>,
    ) {
      const existing = await facade.get<T>(key);
      if (existing !== null) return existing;
      const loaded = await loader();
      if (loaded !== null && loaded !== undefined) {
        await facade.set(key, loaded, ttlMs);
        return loaded;
      }
      return null;
    },
    async setNx(key: string, value: string, ttlMs: number) {
      const existing = getStringSync(key);
      if (existing !== null) return false;
      await facade.setString(key, value, ttlMs);
      return true;
    },
    async incr(key: string, ttlMs?: number) {
      return facade.incrBy(key, 1, ttlMs ?? 0);
    },
    async incrBy(key: string, amount: number, ttlMs: number) {
      const raw = getStringSync(key);
      const current = raw !== null ? Number(raw) : 0;
      const next = (Number.isFinite(current) ? current : 0) + amount;
      await facade.setString(
        key,
        String(next),
        ttlMs > 0 ? ttlMs : undefined,
      );
      return next;
    },
    async sAdd(key: string, members: string | readonly string[]) {
      let set = sets.get(key);
      if (!set) {
        set = new Set();
        sets.set(key, set);
      }
      const items = typeof members === "string" ? [members] : members;
      let added = 0;
      for (const m of items) {
        if (!set.has(m)) {
          set.add(m);
          added += 1;
        }
      }
      return added;
    },
    async sRem(key: string, members: string | readonly string[]) {
      const set = sets.get(key);
      if (!set) return 0;
      const items = typeof members === "string" ? [members] : members;
      let removed = 0;
      for (const m of items) {
        if (set.delete(m)) removed += 1;
      }
      return removed;
    },
    async sMembers(key: string) {
      return [...(sets.get(key) ?? [])];
    },
    async sCard(key: string) {
      return sets.get(key)?.size ?? 0;
    },
    async takeLock(key: string, ttlMs: number) {
      const now = Date.now();
      const existing = locks.get(key);
      if (existing && existing.expiresAt > now) {
        return null;
      }
      const token = Symbol("lock");
      locks.set(key, { token, expiresAt: now + ttlMs });
      return async () => {
        const current = locks.get(key);
        if (current?.token === token) {
          locks.delete(key);
        }
      };
    },
  };

  return facade;
}

function createNoopLogger(): Logger {
  const logger: Logger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    child: () => logger,
  } as unknown as Logger;
  return logger;
}

export interface MockModuleServicesOverrides
  extends Omit<
    Partial<ModuleServices>,
    "helpers" | "observability" | "modules" | "moduleConfig" | "client"
  > {
  helpers?: Partial<DbHelpers> & {
    cache?: Partial<CacheFacade>;
    moduleData?: Partial<MockModuleDataHelper>;
  };
  observability?: {
    logger?: Partial<Logger>;
    healthMonitor?: ModuleServices["observability"]["healthMonitor"];
  };
  modules?: Partial<ModuleRegistryAccess>;
  moduleConfig?: Partial<ModuleConfigService>;
  client?: Partial<Client>;
}

/**
 * Creates a full in-memory `ModuleServices` mock for unit testing modules and
 * helpers without database, Redis, or Discord gateway connections.
 */
export function createMockModuleServices(
  overrides: MockModuleServicesOverrides = {},
): ModuleServices {
  const moduleName = overrides.moduleName ?? "test-module";

  const baseModuleData = createInMemoryModuleData();
  const moduleData = {
    ...baseModuleData,
    ...overrides.helpers?.moduleData,
  };

  const baseCacheFacade = createInMemoryCacheFacade();
  const cacheFacade: CacheFacade = {
    ...baseCacheFacade,
    ...overrides.helpers?.cache,
  };

  const helpers = {
    ...overrides.helpers,
    cache: cacheFacade,
    moduleData,
  } as unknown as DbHelpers;

  const guildConfigStore = new Map<string, Record<string, unknown>>();
  const config: ModuleConfigAccess = overrides.config ?? {
    async get(guildId, key) {
      return guildConfigStore.get(guildId)?.[key];
    },
    async set(guildId, key, value) {
      const current = guildConfigStore.get(guildId) ?? {};
      current[key] = value;
      guildConfigStore.set(guildId, current);
    },
    async getAll(guildId) {
      return { ...(guildConfigStore.get(guildId) ?? {}) };
    },
    async update(guildId, key, updater) {
      const current = guildConfigStore.get(guildId) ?? {};
      const next = updater(current[key]);
      current[key] = next;
      guildConfigStore.set(guildId, current);
      return next;
    },
    async reset(guildId, key) {
      const current = guildConfigStore.get(guildId);
      if (current) delete current[key];
    },
  };

  const moduleConfigStore = new Map<string, Record<string, unknown>>();
  const moduleConfig: ModuleConfigService = {
    async read(guildId, mod, key) {
      const record = moduleConfigStore.get(`${guildId}:${mod}`);
      if (!record) return undefined;
      return key !== undefined ? record[key] : { ...record };
    },
    async save(guildId, mod, key, value) {
      const k = `${guildId}:${mod}`;
      const record = moduleConfigStore.get(k) ?? {};
      record[key] = value;
      moduleConfigStore.set(k, record);
    },
    ...overrides.moduleConfig,
  };

  const cache = overrides.cache ?? createInMemoryNamespacedCache();

  const modules: ModuleRegistryAccess = {
    isEnabled: () => true,
    ...overrides.modules,
  };

  const baseLogger = createNoopLogger();
  const logger: Logger = overrides.observability?.logger
    ? ({ ...baseLogger, ...overrides.observability.logger } as Logger)
    : baseLogger;

  const client = {
    guilds: {
      cache: new Map(),
      fetch: async () => null,
    },
    user: { id: "bot-user-id", tag: "Lumi#0000" },
    isReady: () => true,
    ...overrides.client,
  } as unknown as Client;

  const services: ModuleServices = {
    discord: overrides.discord ?? { PermissionFlagsBits },
    permits:
      overrides.permits ??
      ({
        explainPermit: async () => ({ allowed: true }),
      } as unknown as PermitRepository),
    config,
    moduleConfig,
    ui: overrides.ui ?? ({} as typeof Ui),
    scheduler: overrides.scheduler ?? ({} as DistributedScheduler),
    observability: {
      logger,
      ...(overrides.observability?.healthMonitor !== undefined
        ? { healthMonitor: overrides.observability.healthMonitor }
        : {}),
    },
    client,
    modules,
    helpers,
    cache,
    moduleName,
    ...(overrides.invalidation !== undefined
      ? { invalidation: overrides.invalidation }
      : {}),
    ...(overrides.paths !== undefined ? { paths: overrides.paths } : {}),
    ...(overrides.capabilities !== undefined
      ? { capabilities: overrides.capabilities }
      : {}),
    ...(overrides.modlog !== undefined ? { modlog: overrides.modlog } : {}),
    ...(overrides.rpc !== undefined ? { rpc: overrides.rpc } : {}),
  };

  services.data =
    overrides.data ?? createScopedDataStore(moduleData, moduleName, services);

  return services;
}
