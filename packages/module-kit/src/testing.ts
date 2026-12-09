import type { NamespacedCache } from "@lumi/cache";
import type { CacheFacade, DatabaseServices } from "@lumi/db";
import type { Logger } from "@lumi/observability";
import type { PermitRepository } from "@lumi/permits";
import type { DistributedScheduler } from "@lumi/scheduler";
import type * as Ui from "@lumi/ui";
import { type Client, PermissionFlagsBits } from "discord.js";
import { createScopedDataStore, type UnderlyingDataHelper } from "./data.js";
import { createModuleLocks } from "./lock.js";
import type {
  ModuleConfigAccess,
  ModuleConfigService,
  ModuleRegistryAccess,
  ModuleServices,
  ModuleShopService,
  ShopPerkDefinition,
} from "./types.js";

interface StoredEntry<T> {
  value: T;
  expiresAt: number | null;
}

function isExpired(entry: { expiresAt: number | null }): boolean {
  return entry.expiresAt !== null && entry.expiresAt <= Date.now();
}

export interface MockModuleDataHelper extends UnderlyingDataHelper {
  deleteModule(
    guildId: string | null,
    moduleName: string,
  ): Promise<number>;
  deleteForUser(moduleName: string, userId: string): Promise<number>;
  deleteForGuildUser(
    guildId: string | null,
    moduleName: string,
    userId: string,
  ): Promise<number>;
}

function createInMemoryModuleData(): MockModuleDataHelper {
  const store = new Map<string, StoredEntry<unknown>>();
  const keyOf = (g: string | null, m: string, t: string, k: string) =>
    `${g ?? ""}\0${m}\0${t}\0${k}`;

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
    async get<T>(g: string | null, m: string, t: string, k: string) {
      const entry = getEntry(keyOf(g, m, t, k));
      return entry ? (entry.value as T) : null;
    },

    async getMany<T>(
      g: string | null,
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
      g: string | null,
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

    async delete(g: string | null, m: string, t: string, k: string) {
      return store.delete(keyOf(g, m, t, k)) ? 1 : 0;
    },

    async incr(
      g: string | null,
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
      g: string | null,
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

    async take<T>(g: string | null, m: string, t: string, k: string) {
      const full = keyOf(g, m, t, k);
      const entry = getEntry(full);
      if (!entry) return null;
      store.delete(full);
      return entry.value as T;
    },

    async takeIf<T>(
      g: string | null,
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
      guildId?: string | null;
      moduleName: string;
      targetId?: string;
      key?: string;
      prefix?: string;
      after?: { id: string };
      limit?: number;
    }) {
      const limit =
        query.limit === undefined || !Number.isFinite(query.limit)
          ? 1_000
          : Math.max(1, Math.trunc(query.limit));
      const results: Array<{ id: string; key: string; value: T }> = [];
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
        if (query.guildId !== undefined && g !== (query.guildId ?? "")) continue;
        if (m !== query.moduleName) continue;
        if (query.targetId !== undefined && t !== query.targetId) continue;
        if (query.key !== undefined && k !== query.key) continue;
        if (query.prefix !== undefined && !k.startsWith(query.prefix)) continue;
        if (query.after !== undefined && rawKey <= query.after.id) continue;
        results.push({ id: rawKey, key: k, value: entry.value as T });
      }
      results.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const hasMore = results.length > limit;
      return { rows: hasMore ? results.slice(0, limit) : results, hasMore };
    },

    async deleteTarget(g: string | null, m: string, t: string) {
      let count = 0;
      const targetGuild = g ?? "";
      for (const rawKey of [...store.keys()]) {
        const [rg, rm, rt] = rawKey.split("\0");
        if (rg === targetGuild && rm === m && rt === t) {
          store.delete(rawKey);
          count += 1;
        }
      }
      return count;
    },

    async deleteModule(g: string | null, m: string) {
      let count = 0;
      const targetGuild = g ?? "";
      for (const rawKey of [...store.keys()]) {
        const [rg, rm] = rawKey.split("\0");
        if (rg === targetGuild && rm === m) {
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

    async deleteForGuildUser(g: string | null, m: string, userId: string) {
      let count = 0;
      const targetGuild = g ?? "";
      for (const rawKey of [...store.keys()]) {
        const [rg, rm, rt] = rawKey.split("\0");
        if (
          rg === targetGuild &&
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
    async set(key, value, ttlMs) {
      store.set(key, {
        value,
        expiresAt: ttlMs !== undefined ? Date.now() + Math.max(1, ttlMs) : null,
      });
    },
    async delete(...keys) {
      for (const key of keys) {
        store.delete(key);
      }
    },
    namespace() {
      return cache;
    },
    close() {
      store.clear();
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
      await facade.setString(key, String(next), ttlMs > 0 ? ttlMs : undefined);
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

export interface MockModuleServicesOverrides extends Omit<
  Partial<ModuleServices>,
  "db" | "observability" | "modules" | "moduleConfig" | "client"
> {  db?: Partial<DatabaseServices> & {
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

function createInMemoryShop(): ModuleShopService {
  const perks = new Map<string, ShopPerkDefinition>();
  return {
    register(perk) {
      perks.set(perk.key, perk);
      return () => {
        if (perks.get(perk.key) === perk) perks.delete(perk.key);
      };
    },
    get: (key) => perks.get(key),
    list: () => Array.from(perks.values()),
  };
}

/**
 * Creates a full in-memory `ModuleServices` mock for unit testing modules and
 * database without a Postgres pool, Redis connection, or Discord gateway.
 */
export function createMockModuleServices(
  overrides: MockModuleServicesOverrides = {},
): ModuleServices {
  const moduleName = overrides.moduleName ?? "test-module";

  const baseModuleData = createInMemoryModuleData();
  const moduleData = {
    ...baseModuleData,
    ...overrides.db?.moduleData,
  };

  const baseCacheFacade = createInMemoryCacheFacade();
  const cacheFacade: CacheFacade = {
    ...baseCacheFacade,
    ...overrides.db?.cache,
  };

  const db = {
    ...overrides.db,
    cache: cacheFacade,
    moduleData,
  } as unknown as DatabaseServices;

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
    async read(guildId, key) {
      return moduleConfigStore.get(guildId)?.[key];
    },
    async save(guildId, key, value) {
      const record = moduleConfigStore.get(guildId) ?? {};
      record[key] = value;
      moduleConfigStore.set(guildId, record);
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

  const services = {
    discord: overrides.discord ?? { PermissionFlagsBits },
    permits:
      overrides.permits ??
      ({
        explainPermit: async () => ({ allowed: true, rows: [] }),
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
    db,
    locks: createModuleLocks(cacheFacade),
    cache,
    moduleName,
    ...(overrides.paths !== undefined ? { paths: overrides.paths } : {}),
    ...(overrides.capabilities !== undefined
      ? { capabilities: overrides.capabilities }
      : {}),
    ...(overrides.modlog !== undefined ? { modlog: overrides.modlog } : {}),
    ...(overrides.rpc !== undefined ? { rpc: overrides.rpc } : {}),
    shop: overrides.shop ?? createInMemoryShop(),
  } as ModuleServices;

  services.data =
    overrides.data ?? createScopedDataStore(moduleData, moduleName, services);

  return services;
}
