# Cache

Package: `@lumi/cache` (`packages/cache/src/cache.ts`).

## Model

Two tiers:

- **L1**: per-process bounded LRU `Map`, `l1MaxSize` entries (default 10k), local
  TTL capped by `l1TtlMs` (required, 5 s in the bot). The cap bounds staleness if
  pub/sub is down.
- **L2**: Redis strings, TTL with ±10% jitter to stop synchronized expiry waves.

`null` is cached in the **same key** as a positive value with a short negative
TTL. There is no separate `neg:` key, so a positive write always replaces a
negative marker.

Loads are coalesced per process. If a key is invalidated while a load is in
flight, the flight is marked discarded; the late result is still returned to the
original caller but is never written to L1 or Redis. Invalidation epochs are
tracked **per namespace**, so writing one namespace never discards another's
in-flight fills.

## Usage

```ts
const cache = new Cache({
  redis,
  invalidation,
  metrics: prometheusCacheMetrics,
  defaultNegativeTtlMs: TTL.cacheNegative,
  l1TtlMs: TTL.cacheL1,
});
const config = cache.namespace("config");

const value = await config.getOrLoad(key, ttlMs, () => loader(), {
  negativeTtlMs: TTL.moduleConfig,
});
```

The surface is `getOrLoad`, `set`, `delete`, `namespace`, `close`. Rules:

- Always call `namespace(name)`. The name is the metrics label; never derive it
  from a key.
- Every TTL comes from the `TTL` table in `@lumi/module-kit`; a cache without a
  stated budget is a cache without a bound.
- `getOrLoad` returns `T | null`. Do not cast `null` to `T`.
- `delete(...keys)` goes through the invalidation bus: local drop -> Redis DEL ->
  publish. Call it **after** the database transaction commits.
- Do not cache whole ORM rows unless the value round-trips through `devalue`
  (Date, BigInt, Map, Set are supported).
- Do not add a cache for a key nobody invalidates.
- `close()` releases the bus subscriptions; the shutdown coordinator calls it.

## Module cache access

First-party modules use `services.db.cache`, a Redis-backed `CacheFacade` from
`@lumi/db`, not `@lumi/cache` and not a raw Redis client. Add-ons use the
top-level `services.cache`, a `NamespacedCache` already scoped to
`mod:<module>`.

```ts
const key = "my-module:state:" + guildId;
await services.db.cache.set(key, value, 60_000);
const value = await services.db.cache.get<MyState>(key);
await services.db.cache.del(key);
```

Available primitives: `get`, `getMany`, `getString`, `set`, `setString`, `del`,
`getOrLoad`, `setNx`, `incr`, `incrBy`, `sAdd`, `sRem`, `sMembers`, `sCard`,
`takeLock`. `takeLock` returns `null` when Redis is absent or the lock is held,
so check `cache.distributed` when the two cases need different handling. The
facade uses JSON, has per-process single-flight for `getOrLoad`, and returns
null/no-op when Redis is absent. `@lumi/cache` remains the guild-config L1+L2
cache used by `ConfigService`; helpers never bypass it.

Modules that need serialized read-modify-write work should use the
`@lumi/module-kit` lock helpers: `withKeyLock` (waits, then throws),
`withTryKeyLock` (single attempt, returns `{ acquired }`), and `tryKeyLock`
(manual release). They always take a process-local lock, add a Redis lock when
`distributed` is true, and release the Redis lock only if the token still
matches. Role-menu selection, temporary voice creation/cleanup, rejoin expiry
updates, tickets, warns, backups, autorecovery, and verification use them.

### `createTieredRecordCache<T>` (`@lumi/db`)

DB helpers that serve high-frequency point lookups (such as `services.db.utility.tempvc.findChannel`)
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
first, then publishes. The message carries `keys` and `timestamp` only —
positions are fully qualified (`<namespace>:<key>`), so there is no second label
that can disagree with the key. `Cache.delete(...keys)` drops local entries,
`DEL`s the Redis keys, then calls `invalidate(keys)`; subscribers drop matching
L1 entries, bump the owning namespace epoch, and discard its flights. On
reconnect, `onResync` clears all local entries.

## Metrics

`lumi_cache_l1_hits_total`, `lumi_cache_l2_hits_total`, `lumi_cache_misses_total`,
`lumi_cache_writes_total`, `lumi_cache_evictions_total`,
`lumi_cache_invalidations_total`, `lumi_cache_fill_duration_seconds`,
`lumi_cache_stale_writes_total`, all labelled `cache="<namespace>"`.

Every lookup records exactly one of L1 hit / L2 hit / miss, so
`hits + misses` equals the number of probes. Requests that join an in-flight
fill are not probes and record nothing.
