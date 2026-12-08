export interface ScopedDataListPage<T> {
  rows: Array<{ id: string; key: string; value: T }>;
  hasMore: boolean;
}

export interface ScopedDataListOptions {
  prefix?: string;
  limit?: number;
  after?: string;
}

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
  list<T>(options?: ScopedDataListOptions): Promise<ScopedDataListPage<T>>;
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
