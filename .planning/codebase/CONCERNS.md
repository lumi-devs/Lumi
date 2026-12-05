---
last_mapped_commit: 4d34c808ec87eb592f64d289fabefa15995b0c56
last_mapped_at: 2026-11-30
---

# Codebase Concerns

**Analysis Date:** 2026-11-30

## Tech Debt

**Circular Cross-Layer Coupling Between Core and Admin:**

- Issue: `src/core/` and `src/admin/` are mutually dependent. Core dispatcher and service initializers instantiate admin hub panels and permission commands (`src/admin/panel/HubPanel.ts`, `src/admin/commands/index.ts`), while admin handlers import core runtime contracts, dispatch types, and command registries (`src/core/contracts.ts`, `src/core/dispatch.ts`).
- Files: `src/core/dispatch.ts:18`, `src/core/contracts.ts:1-38`, `src/admin/panel/HubPanel.ts:24-35`, `src/admin/panel/registry.ts:1-45`
- Impact: Prevents clean package extraction of the admin panel into an independent subsystem; makes unit testing admin components in isolation difficult without instantiating core mocks.
- Fix approach: Decouple admin panel interactions via an event or action bus interface in `@lumi/module-kit`, allowing `src/admin/` to register as a consumer of core without core directly referencing admin panel classes.

**Downward Dependency Inversion Violations (Core Importing Modules):**

- Issue: Central admin panel routing logic directly imports internal admin components and stores from downstream toggleable feature modules instead of discovering them dynamically.
- Files: `src/admin/panel/registry.ts:14-22` (imports `modules/utility/tempvc/admin.js`, `modules/roles/autorole/admin.js`, `modules/roles/voiceroles/admin.js`, `modules/role-menus/menu/admin.js`)
- Impact: If a module is removed, renamed, or converted into an external add-on, compilation breaks in `src/admin/`. Violates the open-closed principle and core modularity invariants.
- Fix approach: Migrate module admin panels strictly to `modules/<category>/<module>/admin.ts` using the `admin` extension point in `defineModule` from `@lumi/module-kit`. The admin hub should query the active `ModuleManager` for registered module panel builders dynamically by module ID.

**Ad-Hoc Synthetic Duck-Typed Interaction Shims for Prefix Commands:**

- Issue: Legacy text-message prefix command dispatcher (`handlePrefixMessage`) constructs a 170-line synthetic duck-typed object mimicking Discord.js `ChatInputCommandInteraction`, cast via `as never`.
- Files: `src/core/prefix.ts:142-312`, `src/core/syntheticInteraction.ts:1-170`
- Impact: Highly fragile. Any update to Discord.js interaction methods (e.g. changes in `editReply`, `followUp`, `showModal`, or `MessageFlags`) causes runtime crashes that escape TypeScript compile-time type checking.
- Fix approach: Refactor command handlers in `@lumi/module-kit` to receive a unified, slim `CommandContext` abstraction instead of passing raw Discord.js `ChatInputCommandInteraction` objects directly down to business logic.

**Monolithic Service Locator with Cyclic Initialization Hacks:**

- Issue: The `BotServices` interface passes 14 disparate subsystem references across the entire application. During startup, circular dependencies force temporary initialization hacks such as `addons: null as unknown as AddonManager`.
- Files: `src/core/contracts.ts:15-38`, `src/index.ts:114-128`
- Impact: Violates Interface Segregation Principle; leads to runtime `TypeError: Cannot read properties of null` if a service attempts to access `services.addons` during its early `init` phase.
- Fix approach: Break `BotServices` into scoped, role-specific contexts (`ModuleServices`, `AdminServices`, `DispatchServices`) and initialize services using a staged dependency graph.

**Two-Tier Cache L1 Hard Cap & Lazy Eviction:**

- Issue: In `packages/cache/src/cache.ts`, the L1 in-memory cache TTL is unconditionally hard-capped at 5,000ms (`l1MaxTtlMs = 5000`), regardless of the TTL requested by callers (which may be 60s or more). Furthermore, expired L1 cache entries are only pruned lazily upon a subsequent `get()` for that exact key or when total entries exceed `l1MaxSize = 10000`.
- Files: `packages/cache/src/cache.ts:99-100`, `packages/cache/src/cache.ts:178-208`
- Impact: Forces frequent L2 Redis lookups and deserializations via `devalue` even for static, read-heavy guild configuration data. Under high guild concurrency, memory retains expired entries until LRU eviction sweeps are triggered.
- Fix approach: Introduce configurable per-namespace L1 TTL caps (`ConfigCache` vs `EphemeralCache`) and add an active, periodic timer-based sweep to prune expired entries.

**Heterogeneous Persistence Models (Dedicated Tables vs Generic `ModuleData`):**

- Issue: Persistent state is bifurcated: modern modules store state in the generic `module_data` table via `ScopedDataStore`, whereas legacy modules maintain dedicated Prisma models (`leveling_users`, `economy_configs`, `tempvc_channels`, `ticket_categories`, `role_menu_groups`).
- Files: `packages/db/prisma/schema.prisma:104-226`, `packages/db/prisma/schema.prisma:300-511`, `packages/db/src/helpers/moduleData.ts:1-120`
- Impact: Creates schema maintenance overhead, complicates database migrations, and prevents unified guild data wipe/export routines required for GDPR compliance.
- Fix approach: Progressively migrate dedicated module tables to namespaced scopes within `module_data` using versioned background data migration scripts.

**Dashboard Three-Way Split Architecture:**

- Issue: `apps/dashboard` accesses state through three uncoordinated channels: direct PostgreSQL queries via Prisma, direct Redis key lookups, and HTTP RPC calls to the bot core (`127.0.0.1:8091`).
- Files: `apps/dashboard/src/lib/server/rpc.ts:1-120`, `apps/dashboard/src/lib/server/db.ts:1-45`, `apps/dashboard/src/lib/server/session.ts:1-85`
- Impact: Direct database mutations performed by the dashboard bypass the bot's cache invalidation bus unless explicitly triggered; potential state desynchronization if RPC endpoints are unreachable.
- Fix approach: Route all live guild configuration updates through the bot's RPC API, reserving direct database access solely for dashboard-owned web sessions and OAuth state.

## Known Bugs

**Discord Gateway Voice State Reconnect Resets:**

- Symptoms: Voice playback halts or audio player detaches when Discord Gateway reconnects or resumes during network hiccups.
- Files: `modules/community/audio/src/index.ts:85-120`, `packages/audio/src/manager.ts:45-92`
- Trigger: Shoukaku reconnection timing racing against Discord gateway `VOICE_SERVER_UPDATE` and `VOICE_STATE_UPDATE` events.
- Workaround: Audio player auto-reconnect logic exists, but manual replay may occasionally be necessary if the voice server endpoint changes during reconnect.

**Permit Node Cache Invalidation Gap on Discord Role Mutation:**

- Symptoms: When a Discord administrator modifies member roles directly in Discord, the member continues to have access to restricted commands for up to 60 seconds.
- Files: `packages/permits/src/evaluator.ts:45-80`, `src/core/commandGuards.ts:35-65`
- Trigger: Evaluated permit node results are cached in Redis under `permit:eval:<guildId>:<userId>` with a 60-second TTL. Discord `guildMemberUpdate` gateway events do not proactively evict the evaluated user permit cache.
- Workaround: Wait for the 60s TTL to expire, or invoke `/permit explain` to force an uncached evaluation.

**Autocomplete Response Timeout Under Uncoalesced Database Queries:**

- Symptoms: Discord client displays "Unable to load options" during command autocomplete.
- Files: `src/core/dispatch.ts:240-275`, `modules/community/tickets/src/commands/tag.ts:45-70`
- Trigger: Autocomplete interactions expire after 3 seconds. When typing rapidly, multiple concurrent queries hit the database without debouncing or request coalescing.
- Workaround: Keep queries scoped to L1/L2 caches and reject stale autocomplete promises when a newer input arrives.

## Security Considerations

**In-Process Execution of Third-Party Addons:**

- Risk: Addons installed via `AddonManager` execute inside the main Node/Bun process. While Biome rules enforce import restrictions on repository files, external addons installed via git could access global runtime APIs (`process.env`, `fs`, `child_process`).
- Files: `packages/downloader/src/validator.ts:1-95`, `packages/module-runtime/src/loader.ts:110-165`
- Current mitigation: Addons are owner-only installations; downloader enforces flat directory isolation (`data/addons/`), bans path traversal (`..`), validates `manifest.json` schemas, and blocks disallowed npm dependencies.
- Recommendations: Run third-party addons inside isolated worker threads or V8 isolates with restricted capability grants.

**Internal RPC Control Server Exposure:**

- Risk: Internal HTTP control server (`src/core/rpcRouter.ts`) exposes privileged endpoints for modifying module states, triggering guild backups, and executing server commands.
- Files: `src/core/rpcRouter.ts:1-89`, `src/core/rpcRoutes.ts:1-685`
- Current mitigation: Binds to loopback `127.0.0.1` by default; requires `RPC_INTERNAL_TOKEN` Bearer authentication for all remote requests.
- Recommendations: Ensure firewalls and Docker network policies prevent public exposure of port 8091 when deploying multi-container clusters.

**Dynamic Regex Denial of Service (ReDoS) in Automod and Ticket Tags:**

- Risk: Server administrators configuring custom automod regex filters or ticket autotag rules could introduce catastrophic backtracking expressions that block the Node/Bun event loop.
- Files: `modules/security/automod/src/index.ts:75-110`, `modules/community/tickets/src/index.ts:130-165`
- Current mitigation: Basic regex compilation check on save.
- Recommendations: Enforce timeout-bounded regex matching using Google's `re2` engine or a WebAssembly sandbox for user-supplied patterns.

## Performance Bottlenecks

**Synchronous Canvas Rendering Blocking the Event Loop:**

- Area: Leveling rank cards (`modules/community/leveling/src/cards/rankCard.ts`) and quote card rendering (`modules/community/quote/src/render.ts`) utilize `canvas` (Cairo/Node-Canvas).
- Files: `modules/community/leveling/src/cards/rankCard.ts:1-180`, `modules/community/quote/src/render.ts:1-150`
- Impact: Synchronous image rendering on the main event loop introduces latency spikes (50-250ms) during high message volume, delaying time-critical gateway event processing.
- Current mitigation: Avatar buffer caching in Redis.
- Recommendations: Offload Canvas card rendering to worker threads via `node:worker_threads` or Piscina pool.

**NodeLink Audio Clustering Memory Footprint:**

- Area: Clustered NodeLink audio engine configuration.
- Files: `modules/community/audio/src/index.ts:1-150`
- Impact: Memory consumption increases from ~156MB to ~513MB when `NODELINK_CLUSTER=true` is enabled due to multi-worker allocation.
- Recommendations: Maintain `NODELINK_CLUSTER=false` for standard deployments; scale audio worker processes out-of-process on dedicated containers.

**Unbounded Redis Error Log Collection (`ErrorStore`):**

- Area: Central error logging and tracing store (`createErrorStore`).
- Files: `src/core/errorStore.ts:35-80`
- Impact: Stores full error objects, metadata, and stack traces in a Redis list (`lumi:errors:recent`) and individual hashes (`lumi:errors:<uuid>`) with 7-day TTLs. During cascading errors, Redis memory can spike significantly.
- Current mitigation: Capped list trim at 200 recent entries.
- Recommendations: Compress stack traces before storage and set aggressive TTLs (24 hours) on transient connection failure errors.

## Fragile Areas

**Discord 3-Second Interaction Acknowledgment Window:**

- Area: Heavy command execution in `src/core/dispatch.ts`.
- Files: `src/core/dispatch.ts:180-230`
- Risk: Discord requires an interaction acknowledgment (`deferReply` or `reply`) within 3,000ms. If database queries, permit lookups, or license checks exceed 3 seconds under load, Discord marks the interaction invalid, throwing error `10062 Unknown Interaction`.
- Protection: `CommandDispatcher` must unconditionally call `interaction.deferReply()` early for commands declaring `defer: true` or taking longer than 1,500ms.

**Per-Guild Slash Command Registration Rate Limits:**

- Area: Module command synchronization during guild joins, module toggling, or permission updates.
- Files: `src/core/commandSync.ts:25-84`, `src/core/ModuleManager.ts:1-36`
- Risk: Discord API imposes strict per-guild rate limits (200 command updates per day). Rapid toggling of modules or bot restarts across hundreds of guilds can hit HTTP 429 rate limits.
- Protection: Command synchronization hashes command definitions and skips redundant PUT requests when definitions have not changed.

**Redis Pub/Sub Cache Invalidation Coherence:**

- Area: Two-tier cache invalidation bus over Redis Pub/Sub (`packages/redis/src/invalidation.ts`).
- Files: `packages/cache/src/cache.ts:110-135`, `packages/redis/src/invalidation.ts:1-65`
- Risk: Redis Pub/Sub is fire-and-forget (at-most-once delivery). If a network hiccup causes an instance to miss an invalidation packet, its L1 cache remains stale until the 5s TTL expires.
- Protection: The 5-second hard cap on L1 TTL bounds maximum state drift to 5,000ms.

---

_Concerns audit: 2026-11-30_
