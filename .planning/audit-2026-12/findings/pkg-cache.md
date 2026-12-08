# pkg-cache — `@lumi/cache`: 1,068 LOC serving 7 call sites

Scope: `packages/cache/src/*`, `packages/cache/tests/*`, `agents/architecture/cache.md`,
`packages/db/src/cache.ts`, `packages/redis/src/invalidation.ts`, `src/core/{services,ConfigService,blacklist}.ts`,
`src/core/rpcRouter.ts`, `packages/module-kit/src/helpers.ts`, `modules/*/*/config.ts`, `apps/dashboard/src/lib/server/dashboardCache.ts`
| Files: 14 | LOC: 1,102 (pkg) / ~3,400 read

## Summary (max 6 bullets)

- Measured production surface of `@lumi/cache` is **7 call sites**: `getOrLoad` (4), `delete` (3), `namespace` (3). Everything else — `getMany`, `getManyOrLoad`, `setMany`, `has`, `clear`, `onInvalidate`, `get` — has **zero production callers** (~420 LOC + 300 LOC of tests for it).
- Three separate L1+L2+single-flight+negative-cache implementations exist (`@lumi/cache`, `CacheFacade.getOrLoad`, `createTieredRecordCache`) plus four private per-module config Maps. Only the first has pub/sub invalidation.
- `CacheRedis` declares `pttl`/`pipeline`/`scan`/`eval` optional to support Redis clients that do not exist (hard rule: single ioredis endpoint). 5 fallback branches are dead; two of them are live bugs (§F3).
- `InvalidationBus`'s `namespace` argument means three different things; the only non-catch-all subscriber (`ConfigService`, `"config"`) can never receive a message, while its manual workaround makes every guild-config write publish 3× and `DEL` 2× per replica.
- `CircuitBreaker` silently converts a Redis blip into *dropped invalidations and dropped writes* for 30 s with no metric, while still reporting `writes_total` and hydrating local L1 — guaranteed cross-replica divergence.
- `invalidationEpoch` is process-global: any key's invalidation aborts L1 hydration and batch writes for **all** other keys, so the cache never fills on a busy guild-churn workload.

## Findings

### F1 — Delete the unused multi-key / clear / has / subscribe API surface
- Severity: high
- Category: bloat
- Where: `packages/cache/src/cache.ts:410-412` (`has`), `:546-628` (`getMany`), `:630-761` (`getManyOrLoad`), `:795-860` (`setMany`), `:889-944` (`clear`), `:210-219` (`onInvalidate`), `:66-92` (interface)
- Problem: Repo-wide grep of `getMany|getManyOrLoad|setMany|\.has(|onInvalidate|\.clear()` finds callers only in `packages/cache/tests/cache.test.ts` and `packages/module-kit/src/testing.ts` mocks. The bot's only users are `ConfigService` (`getOrLoad`/`delete`), `blacklist.ts` (`getOrLoad`), dashboard (`getOrLoad`/`delete`). This is 420 LOC of implementation + ~300 LOC of tests exercising an API nobody calls, and `getManyOrLoad` additionally has a latent logic bug: a negative-cached entry decodes to `null`, which `:649` cannot distinguish from a miss, so every known-absent key re-runs the batch loader forever.
- Fix: **Delete** `getMany`, `getManyOrLoad`, `setMany`, `has`, `clear`, `onInvalidate`, `get` from `CacheCore`/`NamespacedCacheView`/`NamespacedCache` and the corresponding tests. `getOrLoad` already covers every real workload (it does the L2 read internally).
- Effort: S
- Confidence: high
- Dedupe-key: cache-dead-multikey-api

### F2 — Split `cache.ts` into file-per-concern; move the L1+flight primitive into `@lumi/cache/l1`
- Severity: medium
- Category: bloat
- Where: `packages/cache/src/cache.ts:1-1068`
- Problem: One file holds 6 unrelated concerns (pub/sub glue, LRU, flight registry, circuit breaker, keyspace validation, Redis codec, view facade). `packages/db/src/cache.ts:306-430` and the 4 module config Maps re-implement the same L1+TTL+flight logic because the primitive is not reachable.
- Fix: after F1 shrinks it, split into `src/types.ts` (public interfaces), `src/keyspace.ts` (`normalizeNamespace` + prefix/label derivation), `src/l1.ts` (`TtlLru<T>`: bounded Map, `get`/`set`/`evict`, single owner of `l1MaxSize`/`l1MaxTtlMs`), `src/flight.ts` (`SingleFlight<T>`: `flights`+`loadGenerations`, `invalidate(key)`, no epoch), `src/circuit.ts` (breaker), `src/core.ts` (getOrLoad/set/delete orchestration), `src/view.ts` (`NamespacedCacheView`+`Cache`+`createCache`), `src/codec.ts` (unchanged). Export `TtlLru` and `SingleFlight` from the package index, then **delete** `createTieredRecordCache` (`packages/db/src/cache.ts:306-430`) and rebuild it as `new TieredCache(new TtlLru(...), new SingleFlight(), redisL2)`. Net: ~600 LOC removed, one L1 implementation in the repo.
- Effort: M
- Confidence: high
- Dedupe-key: cache-god-file-split

### F3 — Drop the optional-Redis-client fallback codepaths
- Severity: medium
- Category: bloat
- Where: `packages/cache/src/cache.ts:15-30` (optional `pttl`/`scan`/`pipeline`/`eval`), `:322`, `:337-360`, `:362`, `:456-464`, `:819-836`, `:905-928`, `:930-931`
- Problem: Every branch exists only for Redis clients without `PTTL`/`PIPELINE`/`SCAN`/`EVAL`, but the only implementations are ioredis (`src/core/services.ts:42`) and the dashboard adapter (`apps/dashboard/src/lib/server/dashboardCache.ts:95-114`). Two are actively wrong: `clear()` at `:905` skips Redis entirely when `scan` is missing and then publishes *no* invalidation (`:930`), leaving peers stale forever; `dropIfStill` at `:462-463` does a non-atomic `GET`-then-`DEL` race. The dashboard's whole `createCacheRedis()` shim exists only to satisfy this hand-rolled structural type.
- Fix: `import type { Redis } from "ioredis"`, make `scan`/`pttl`/`pipeline`/`eval` required, delete `pttl?`/`scan?`/`pipeline?`/`eval?` and every fallback branch (`:322`, `:337-360` non-pipeline half, `:362`, `:456-464` else-branch, `:827-836`, `:905-931` guard). Delete `createCacheRedis()` in the dashboard and pass the `Redis` client directly.
- Effort: S
- Confidence: high
- Dedupe-key: cache-optional-redis-fallbacks

### F4 — Stop the circuit breaker from swallowing writes and deletes
- Severity: high
- Category: bug
- Where: `packages/cache/src/cache.ts:131-176`, `:775-792` (`set`), `:816-859` (`setMany`), `:871-875` (`delete`)
- Problem: `execute()` catches **every** Redis error, returns the fallback, and opens a 30 s breaker. During that window `delete()` becomes a no-op (Redis still holds the old value on every replica) and `set()` skips the Redis write yet still runs `setL1` and `recordWrite` (`:789-792`) — so this replica serves the new value, peers serve the old, and `lumi_cache_writes_total` reports successful writes. Nothing self-heals until TTL expiry. This directly violates "no silent fallbacks" and makes config/blacklist invalidation best-effort at exactly the moment it matters.
- Fix: let `delete`/`set` reject (callers already `.catch()` and log at `:783`), restrict the breaker to read paths (`get`/`mget`/`pttl`) where degradation is safe, and emit `recordInvalidationFailure`/`recordWriteFailure` so a dropped invalidation is visible. Better: delete `CircuitBreaker` (46 LOC) and let ioredis' own `retryStrategy`/`maxRetriesPerRequest` do the degradation.
- Effort: S
- Confidence: high
- Dedupe-key: cache-breaker-swallows-invalidation

### F5 — Replace the global `invalidationEpoch` with a per-namespace epoch
- Severity: medium
- Category: bug
- Where: `packages/cache/src/cache.ts:191`, `:259`, `:388-401`, `:476-499`, `:611-625`, `:693-721`
- Problem: `discardKey` bumps one process-wide counter (`:259`) on *every* invalidation of *any* key in *any* namespace — and `set`/`setMany`/`delete` echo their own publish through `InvalidationBus.invalidate` → local `handleInvalidation` → `discard`, so each write bumps it twice. Any concurrent `get`/`getOrLoad` in the process then skips L1 hydration, and `getManyOrLoad` skips the entire batch write plus records a false `lumi_cache_stale_writes_total`. Under normal guild churn the cache is structurally prevented from filling. The per-key `loadGenerations` map already provides the exact same guarantee for loads.
- Fix: make it `private readonly epochs = new Map<string, number>()` keyed by namespace prefix, bumped only when a discarded key matches that prefix; drop the counter from `discardKey` and keep only the un-cached `invalidationEpoch` comparison local to `get()`. Resync still clears everything.
- Effort: M
- Confidence: high
- Dedupe-key: cache-global-epoch

### F6 — Delete `ConfigService`'s never-firing invalidation subscriber and the duplicate publish
- Severity: high
- Category: coherence
- Where: `src/core/ConfigService.ts:30-44`, `:88-89`; `packages/redis/src/invalidation.ts:96-129`; `packages/cache/src/cache.ts:781-788`
- Problem: `Cache` publishes `invalidate(label, fullKeys)` where `label` is the metrics label `"lumi:config"` and keys are already prefix-qualified (`packages/cache/src/cache.ts:781`). `ConfigService` subscribes to namespace `"config"` (`:34`), which `handleInvalidation` never matches, so the listener, `unsubscribe`, and `close()` are dead. To compensate, `mutate` manually calls `invalidation.invalidate("config", [guildId])` (`:89`) after `cache.delete(guildId)` (`:88`), which *does* match that listener — on every replica, including itself — and that listener then calls `cache.delete(...keys)` with keys that are already qualified, i.e. it would target `lumi:config:lumi:config:<id>`. Net effect per config write: 3 pub/sub publishes, 2 extra Redis `DEL`s per replica, one `void`-ed unawaited promise, and a latent wrong-key bug.
- Fix: **Delete** `ConfigService.ts:30-44` (subscriber, `unsubscribe`, `close()`), the `invalidation` option, and line `:89`. `CacheCore`'s catch-all subscription already drops L1 on every replica. Structurally, remove the `namespace` field from `InvalidationMessage`/`subscribe`/`invalidate` — keys are fully qualified, so `subscribe(listener)` + `invalidate(keys)` is sufficient and removes the entire label-vs-namespace footgun. Also delete the now-unused `configCache`/`invalidation` deps on `RpcDeps` (`src/core/rpcRouter.ts:217-220`, never invoked).
- Effort: S
- Confidence: high
- Dedupe-key: cache-invalidation-namespace-mismatch

### F7 — Fix the L1 staleness budget and add a `close()` that releases bus listeners
- Severity: medium
- Category: bug
- Where: `packages/cache/src/cache.ts:205`, `:207`, `:221-234`, `:264-270`; `agents/architecture/cache.md:9-10`; `src/core/services.ts:42-48`
- Problem: The doc promises "local TTL capped at 5 seconds… bounds staleness if pub/sub is down", but the default is `options.defaultTtlMs ?? 60_000` (`:205`) and `createCoreServices` never passes `l1MaxTtlMs`, so guild config can be served **60 s** stale on a replica whose subscriber has dropped — exactly the failure mode the cap was supposed to bound. Separately, `setupInvalidationHandlers` discards both disposers and `CacheCore` has no `close()`, so `subscribe`/`onResync` closures are retained for process lifetime; the dashboard's `close()` (`dashboardCache.ts:144`) only closes the bus, and every `new Cache()` in tests/scripts leaks a listener. `loadGenerations` (`:267`) is also leaked permanently for any key invalidated while its loader is still in flight (`:540` only deletes on generation match).
- Fix: default `l1MaxTtlMs` to `5_000` (match the doc) and pass it explicitly in `services.ts`; store both disposers and add `close(): void` to `Cache`/`NamespacedCacheView`; delete the `loadGenerations` entry unconditionally in `runFlight`'s `finally` (the generation check belongs on the write, not the cleanup).
- Effort: S
- Confidence: high
- Dedupe-key: cache-l1-ttl-budget-and-dispose

### F8 — Make cache metrics distinguishable instead of double-counting
- Severity: low
- Category: bug
- Where: `packages/cache/src/cache.ts:402`, `:433`, `:498`, `:532`, `:857-859`
- Problem: `getOrLoad` records a **miss** at `:433` before touching Redis, then `runFlight` records a **hit** at `:498` for the same call when L2 answers — so `hits + misses` exceeds the number of calls and hit-rate is uncomputable. L1 hits and L2 hits share one counter, so `lumi_cache_hits_total` cannot be used to size L1. `getMany`/`get` do the same. `:857-859` spins a loop over `prepared` purely to increment a counter.
- Fix: emit `recordL1Hit` / `recordL2Hit` / `recordMiss` (three counters, same labels) and record exactly one per lookup; drop the `recordMiss` at `:433`; replace the loop with `for (let i = 0; i < prepared.length; i++)` → `metrics.recordWrite(label, prepared.length)`. Update `agents/architecture/cache.md:58-64`.
- Effort: S
- Confidence: high
- Dedupe-key: cache-metrics-double-count

### F9 — Consolidate the three L1/single-flight/negative-cache implementations onto `@lumi/cache`
- Severity: medium
- Category: coherence
- Where: `packages/cache/src/cache.ts:414-544`; `packages/db/src/cache.ts:181-227` and `:306-430`; `packages/module-kit/src/helpers.ts:71-118`; `modules/logging/logs/config.ts:16-44`, `modules/community/leveling/config.ts:138-170`, `modules/roles/voiceroles/config.ts:13-45`, `modules/utility/tempvc/config.ts:10-54`
- Problem: The same concern exists four times with three different negative-cache encodings (`null` under the same key via devalue; `"__null__"` sentinel via JSON; not cached at all), three different eviction strategies, and only one with cross-replica invalidation. The four module copies are byte-identical (~45 LOC each) and invalidate **locally only** — `clearLoggingConfigCache` is not even called anywhere, while the other three are called from the admin path so only the replica that handled the click refreshes. Meanwhile `readTypedConfig`/`invalidateTypedConfig`, the module-kit API designed to replace exactly those copies, has **zero** production callers (only `packages/module-kit/tests/*`) and `services.cache` has zero callers in `modules/`.
- Fix: canonical = `@lumi/cache` (post-F2 `TtlLru` + `SingleFlight` + pub/sub). Delete `createTieredRecordCache` and `CacheFacade.getOrLoad` (`packages/db/src/cache.ts:181-227`), or better delete the 4 module Maps and route them through `readTypedConfig` so config invalidation goes through `services.cache.delete` → real bus. Delete whichever path is not chosen; do not keep both.
- Effort: L
- Confidence: high
- Dedupe-key: cache-three-l1-impls

### F10 — No TTL budget: five hardcoded regimes across four layers
- Severity: low
- Category: coherence
- Where: `src/core/ConfigService.ts:7` (60 s), `src/core/blacklist.ts:4` (60 s), `src/core/services.ts:46-47` (60 s / 15 s), `packages/db/src/helpers/moduleData.ts:36-40` (60 s / 120 s / 10 s), `packages/db/src/helpers/{roles,tickets,utility,audio}.ts` (30-60 s), `modules/*/*/config.ts:16,138,13,10` (15 s), `apps/dashboard/src/lib/server/dashboardCache.ts:124-137` (45 s / 60 s)
- Problem: 12 independently chosen TTL constants with no stated rule; the only relation between them is accidental. Nothing documents why config is 60 s in `ConfigService` but 15 s in the module copies — the two can be observed disagreeing for the same guild within one process. `VersionTtlMs = CacheTtlMs * 2` (120 s) in `moduleData.ts:37` sits above a 10 s L1, which no reader can predict.
- Fix: one exported `TTL` table (`@lumi/cache`: `CONFIG`, `DATA`, `NEGATIVE`, `VERSION`, `DASHBOARD`) with the rationale in a comment; every constant above references it, and a test asserts every value is a member. Low priority until F9 picks a single cache layer.
- Effort: S
- Confidence: medium
- Dedupe-key: cache-ttl-budget-none

## Deletion candidates (table)
| path | reason | risk |
| --- | --- | --- |
| `packages/cache/src/cache.ts:210-219,410-412,546-761,795-860,889-944` | zero production callers (only tests + mocks) | low — verify no addon imports `@lumi/cache` (banned by `biome.json:48`) |
| `packages/cache/tests/cache.test.ts` — the `getMany`/`getManyOrLoad`/`setMany`/`clear` cases | tests for deleted API | low |
| `packages/cache/src/cache.ts:15-30` optional methods + 5 fallback branches | clients that don't exist; two are bugs | low |
| `packages/cache/src/cache.ts:131-176` `CircuitBreaker` | swallows invalidation (F4) | medium — decide F4 first |
| `src/core/ConfigService.ts:30-44,88-89` subscriber + duplicate publish | never fires; 2 extra DELs per write | low |
| `src/core/rpcRouter.ts:217-220` `configCache`/`invalidation` deps | never invoked | low |
| `packages/module-kit/src/helpers.ts:71-118` `readTypedConfig`/`invalidateTypedConfig` | zero production callers | medium — it is the intended replacement for the 4 module Maps |
| `packages/db/src/cache.ts:181-227` `CacheFacade.getOrLoad` + `:306-430` `createTieredRecordCache` | superseded by `@lumi/cache` primitive | medium — touches `@lumi/db`, own slice |
| `modules/{logging/logs,community/leveling,roles/voiceroles,utility/tempvc}/config.ts` private `setCachedConfig`+TTL | 4 identical copies of a cache layer | medium — needs the canonical path in place first |
| `apps/dashboard/src/lib/server/dashboardCache.ts:95-114` `createCacheRedis()` | exists only because `CacheRedis` is hand-rolled | low after F3 |

## Do-not-touch
- **Single-flight poisoning is not a bug here.** A rejected loader does not poison the flight: `runFlight`'s `finally` (`cache.ts:535-543`) removes the flight on both paths, and every waiter shares the same rejection exactly once. `getManyOrLoad` does the same in its `finally` (`:735-745`). Do not "fix" this.
- **A fill does not publish an invalidation.** Correct: peers holding a negative L1 entry recover within `negativeTtlMs`, and publishing on every fill would storm the bus. Intentional.
- **`null` cached under the same key as a positive value** (`codec.ts:20`, no separate `neg:` key) is deliberate per `agents/architecture/cache.md`; do not introduce a second key space.
- **`devalue` instead of JSON** is deliberate (Date/BigInt/Map/Set round-trip for `Guild.settings`) and must not be swapped for `JSON.stringify` to "unify" with `@lumi/db`.
- **`l1` being one Map shared by all namespaces** is fine once bounded; per-namespace maps would multiply memory with no benefit.
- `invalidate` publishing *full* keys (not namespace-relative) is correct given the catch-all subscriber — only the dead `ConfigService` listener assumed otherwise (F6).
