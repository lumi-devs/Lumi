---
last_mapped_commit: 4d34c808ec87eb592f64d289fabefa15995b0c56
last_mapped_at: 2026-11-30
---
# Codebase Concerns

**Analysis Date:** 2026-11-30

## Tech Debt

**Two-Tier Cache L1 Cap & Lazy Eviction:**
- Issue: In `packages/cache/src/cache.ts`, L1 in-memory cache TTL is hard-capped at 5,000ms (`l1MaxTtlMs = 5000`), regardless of the requested TTL (which may be 60s or more). Furthermore, expired L1 cache entries are only cleaned lazily on `get()` or when the collection hits `l1MaxSize = 10000`.
- Files: `packages/cache/src/cache.ts`
- Impact: Forces frequent L2 Redis lookups even for read-heavy immutable configuration data. Under high guild load, memory can accumulate expired entries until the LRU size threshold triggers a sweep.
- Fix approach: Implement adaptive L1 TTL policies based on cache namespace and introduce periodic timer-based eviction sweeps for expired entries.

**Heterogeneous Persistence Models (Dedicated Tables vs Generic `ModuleData`):**
- Issue: Architectural bifurcation between modern modules storing state in the generic `module_data` table via `ScopedDataStore` (`packages/db/src/helpers/moduleData.ts`) versus legacy feature modules maintaining dedicated Prisma schema models (`leveling_users`, `economy_configs`, `tempvc_channels`, `ticket_categories`).
- Files: `packages/db/prisma/schema.prisma`, `packages/db/src/helpers/`
- Impact: Increases schema maintenance burden, requires dedicated Prisma migrations for feature additions, and prevents unified guild data wipe/export tooling.
- Fix approach: Progressively migrate dedicated module tables to namespaced scopes within `module_data` using versioned data migrations.

**Dashboard Architecture Three-Way Split:**
- Issue: `apps/dashboard` uses a split architecture accessing PostgreSQL directly, Redis directly, and the Bot Core via HTTP RPC (`127.0.0.1:8091`).
- Files: `apps/dashboard/src/lib/server/rpc.ts`, `apps/dashboard/src/lib/server/db.ts`
- Impact: Potential cache desynchronization if dashboard database mutations bypass the bot's invalidation pub/sub bus or if RPC endpoints are temporarily unreachable.
- Fix approach: Consolidate all guild state mutations through the bot's RPC API, reserving direct dashboard database access strictly for dashboard-owned web sessions and OAuth state.

## Known Bugs

**Discord Gateway Voice State Reconnect Resets:**
- Symptoms: Occasional voice track playback halts or audio player detachment when Discord Gateway reconnects or resumes during network hiccups.
- Files: `modules/community/audio/src/index.ts`, `packages/audio/src/manager.ts`
- Trigger: Shoukaku reconnection timing racing against Discord gateway `VOICE_SERVER_UPDATE` events.
- Workaround: Audio player auto-reconnect logic exists, but manual replay may occasionally be necessary.

## Security Considerations

**Third-Party Addon In-Process Execution:**
- Risk: Addon code runs in-process with the main bot application. While Biome rules enforce import restrictions in repository code, external addons installed via git could theoretically abuse global runtime APIs if not strictly validated.
- Files: `packages/downloader/src/validator.ts`, `packages/module-runtime/src/loader.ts`
- Current mitigation: Addons are strictly owner-installed; downloader enforces flat directory isolation (`data/addons/`), bans path traversal (`..`), validates `manifest.json` schemas, and blocks disallowed npm dependencies.
- Recommendations: Implement isolated worker threads or V8 isolates for third-party addon execution.

**RPC Control Server Exposure:**
- Risk: Internal HTTP control server (`src/core/rpcRouter.ts`) exposes privileged endpoints for modifying module states and triggering backups.
- Files: `src/core/rpcRouter.ts`
- Current mitigation: Binds to loopback `127.0.0.1` by default; requires `RPC_INTERNAL_TOKEN` Bearer authentication for all remote requests.
- Recommendations: Ensure firewalls prevent public access to port 8091 when deploying container fleets outside an internal Docker network.

## Performance Bottlenecks

**Canvas Image Generation Latency:**
- Area: Leveling rank cards (`modules/community/leveling/src/cards/`) and quote rendering (`modules/community/quote/src/render.ts`) use Node Canvas (`canvas` package).
- Files: `modules/community/leveling/src/cards/rankCard.ts`, `packages/ui/src/canvas.ts`
- Impact: Synchronous image rendering on the main event loop can introduce latency spikes (50-200ms) under concurrent command bursts.
- Current mitigation: Basic caching of avatar buffers and assets.
- Recommendations: Offload Canvas card rendering to worker threads or pre-render static assets.

**NodeLink Audio Clustering Memory Footprint:**
- Area: Audio subsystem running in clustered NodeLink mode.
- Files: `modules/community/audio/src/index.ts`
- Impact: Memory consumption increases from ~156MB to ~513MB when `NODELINK_CLUSTER=true` is enabled due to multi-worker allocation.
- Recommendations: Keep `NODELINK_CLUSTER=false` for small-to-medium deployments; scale audio nodes horizontally on separate instances.

## Fragile Areas

**Dynamic Slash Command Sync per Guild:**
- Area: Module command synchronization during guild joins, module toggling, or permission updates.
- Files: `src/core/commandSync.ts`, `src/core/ModuleManager.ts`
- Risk: Discord API imposes strict per-guild rate limits (200 command updates per day). Rapid toggling of modules or bot restarts across hundreds of guilds can hit rate limit 429s.
- Protection: Command synchronization hashes command definitions and skips redundant PUT requests when definitions have not changed.

**Cross-Instance Cache Invalidation Pub/Sub Reliability:**
- Area: Invalidation bus over Redis Pub/Sub (`packages/redis/src/invalidation.ts`).
- Files: `packages/cache/src/cache.ts`, `packages/redis/src/invalidation.ts`
- Risk: Redis Pub/Sub is fire-and-forget (at-most-once delivery). If a network partition causes a worker to miss an invalidation message, its L1 cache could serve stale data until the 5s TTL expires.
- Protection: Short L1 TTL (5s) acts as an upper bound on cache desynchronization.

---

*Concerns audit: 2026-11-30*
