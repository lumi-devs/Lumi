# Cache

Package: `@lumi/cache` (`packages/cache/src/cache.ts`).

## Model

Two tiers:

- **L1**: per-process bounded LRU `Map`, default 10k entries, local TTL capped at
  5 seconds. The cap bounds staleness if pub/sub is down.
- **L2**: Redis strings, TTL with ±10% jitter to stop synchronized expiry waves.

`null` is cached in the **same key** as a positive value with a short negative
TTL. There is no separate `neg:` key, so a positive write always replaces a
negative marker.

Loads are coalesced per process. If a key is invalidated while a load is in
flight, the flight is marked discarded; the late result is still returned to the
original caller but is never written to L1 or Redis.

## Usage

```ts
const cache = new Cache({
  redis,
  invalidation,
  metrics: prometheusCacheMetrics,
});
const config = cache.namespace("config");

const value = await config.getOrLoad(key, ttlMs, () => loader(), {
  negativeTtlMs: 15_000,
});
```

Rules:

- Always call `namespace(name)`. The name is the metrics label; never derive it
  from a key.
- `getOrLoad` returns `T | null`. Do not cast `null` to `T`.
- Use `getMany` for a fixed set of independent keys to turn N reads into one
  `MGET`.
- `delete(...keys)` goes through the invalidation bus: local drop -> Redis DEL ->
  publish. Call it **after** the database transaction commits.
- Do not cache whole ORM rows unless the value round-trips through `devalue`
  (Date, BigInt, Map, Set are supported).
- Do not add a cache for a key nobody invalidates.

## Module cache access

Modules and add-ons use `services.helpers.cache`, a Redis-backed
`CacheFacade` from `@lumi/db`, not `@lumi/cache` and not a raw Redis client:

```ts
const key = "my-module:state:" + guildId;
await services.helpers.cache.set(key, value, 60_000);
const value = await services.helpers.cache.get<MyState>(key);
await services.helpers.cache.del(key);
```

Available primitives: `get`, `getString`, `set`, `setString`, `del`,
`getOrLoad`, `setNx`, `incr`, `incrBy`, `sAdd`, `sRem`, `sMembers`, `sCard`,
`takeLock`. `takeLock` returns `null` when Redis is absent or the lock is held,
so check `cache.distributed` when the two cases need different handling. The
facade uses JSON, has per-process single-flight for `getOrLoad`, and returns
null/no-op when Redis is absent. `@lumi/cache` remains the guild-config L1+L2
cache used by `ConfigService`; helpers never bypass it.

Modules that need serialized read-modify-write work should use
`tryWithLock` (`modules/shared/lock.ts`). It always takes a process-local lock,
adds a Redis lock when `distributed` is true, can wait briefly for a busy lock,
and releases the Redis lock only if the token still matches. Role-menu
selection, temporary voice creation/cleanup, and rejoin expiry updates use it.

### `createTieredRecordCache<T>` (`@lumi/db`)

DB helpers that serve high-frequency point lookups (such as `helpers.utility.tempvc.findChannel`)
can use `createTieredRecordCache<T>(cache, options)` from `packages/db/src/cache.ts`:

```ts
const tempVcCache = createTieredRecordCache<CachedTempVcRecord>(cache, {
  prefix: "lumi:tempvc:ch:",
  positiveTtlMs: 60_000,
  negativeTtlMs: 30_000,
  maxEntries: 5_000,
});
```

- **L1 + L2**: bounded in-memory LRU `Map` (`maxEntries`, default `5_000`) backed by Redis via `CacheFacade` when `cache.distributed` is true.
- **Negative caching**: `null` loader results are cached in L1 and stored in Redis as the `__null__` sentinel (`negativeTtlMs`) to avoid repeated DB queries for missing records.
- **Singleflight**: concurrent `getOrLoad(key, loader)` calls for the same key share one in-flight `Promise`.
- **Write-through & invalidation**: `set(key, value)` updates L1 and Redis (`positiveTtlMs` for non-null, `negativeTtlMs` for `null`); `invalidate(key)` drops L1 and `DEL`s the Redis key; `clearLocal()` clears L1.

## Codec

`devalue` (`packages/cache/src/codec.ts`). It preserves `Date`, `BigInt`, `Map`,
`Set`, `undefined`, `NaN`, `-0`. If a value cannot be encoded, the load fails
loudly; fix the value shape rather than falling back to `JSON.stringify`.

## Invalidation contract

`InvalidationBus` (`packages/redis/src/invalidation.ts`) notifies local listeners
first, then publishes. `Cache.delete(...keys)` drops local entries, `DEL`s the
Redis keys, then calls `invalidate`; subscribers drop matching L1 entries and
discard flights. On reconnect, `onResync` clears all local entries.

## Metrics

`lumi_cache_hits_total`, `lumi_cache_misses_total`,
`lumi_cache_negative_hits_total`, `lumi_cache_writes_total`,
`lumi_cache_evictions_total`, `lumi_cache_invalidations_total`,
`lumi_cache_fill_duration_seconds`, `lumi_cache_stale_writes_total`, all labelled
`cache="<namespace>"`.
