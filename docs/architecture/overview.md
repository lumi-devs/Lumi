# System architecture

Lumi v2 is a Bun workspace monorepo: one bot daemon in `src/`, shared infrastructure in `packages/*`, toggleable feature modules in `modules/*`, installable add-ons in `data/addons/`, and a SvelteKit dashboard in `apps/dashboard`. The bot owns Discord state and every write; the dashboard renders data and sends mutations through the bot's internal HTTP API.

## Runtime topology

```mermaid
flowchart LR
  Discord["Discord Gateway and REST"] <--> Bot["Bot daemon (src/index.ts)"]
  Bot --> L1["@lumi/cache L1 LRU"]
  L1 --> Redis["Redis: L2 cache, locks, pub/sub, sessions"]
  L1 --> PG["PostgreSQL: Prisma, guild settings, module data"]
  Bot --> Metrics["Metrics server :9090"]
  Bot --> RPC["Internal RPC :8091"]
  Dash["SvelteKit dashboard"] -->|"Bearer /api/v1/*"| RPC
  Dash -->|"Reads and sessions"| PG
  Dash --> Redis
```

Every replica connects to the same PostgreSQL database and the same Redis endpoint. There is no Redis Cluster or Sentinel support: one endpoint serves cache, locks, pub/sub, cluster heartbeat, command-sync locks, and dashboard sessions. Multi-replica consistency comes from exact-key invalidation over the `lumi:invalidation` pub/sub channel.

## Workspace layout

| Path                        | Role                                                                                                                                                                                                                           |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/`                      | Bot entrypoint and composition root (`index.ts`, `core/services.ts`), command dispatch (`dispatch.ts`, `prefix.ts`), guards and command policy, guild and command sync, RPC server and router, admin hub (`src/admin/panel/`). |
| `packages/module-runtime`   | `ModuleManifestSchema`, topological loader, dependency and conflict checks, `discover` / `loadAll` / `loadOne` / `reload` / `unload`, and the per-guild enablement projection.                                                 |
| `packages/module-contracts` | Type-only manifest, module, command, component, listener, task, RPC, and service contracts.                                                                                                                                    |
| `packages/module-kit`       | Runtime SDK for first-party modules: `defineModule`, scoped data, locks, helpers, `TTL`, and the testing mock.                                                                                                                 |
| `packages/addon-kit`        | Add-on SDK: `defineAddon`, `defineConfig`, `hasPermit`, user-data deletion helpers.                                                                                                                                            |
| `packages/downloader`       | Git repository manager, static add-on validator, dependency installer, atomic install/update/rollback, auto-update state.                                                                                                      |
| `packages/cache`            | L1 LRU plus L2 Redis cache with single-flight fills, negative caching, TTL jitter, and a circuit breaker.                                                                                                                      |
| `packages/redis`            | ioredis wrapper, collision-safe key builders, distributed lock, invalidation bus.                                                                                                                                              |
| `packages/db`               | Prisma client over a `pg` pool, `CacheFacade`, and domain repositories for leveling, economy, stats, tickets, role menus, roles, security, verification, utility, moderation, audio, and `moduleData`.                         |
| `packages/permits`          | Numbered permit chains, wildcard and whitelist-scope evaluation, built-in permits, assignments, schedules, and conditions.                                                                                                     |
| `packages/cron`             | Five-field cron parser and matcher with named weekdays and time-zone support.                                                                                                                                                  |
| `packages/scheduler`        | Cron scheduler with cluster-scoped locks, plus durable one-off jobs leased from PostgreSQL.                                                                                                                                    |
| `packages/ui`               | Components V2 card builders and helpers.                                                                                                                                                                                       |
| `packages/observability`    | pino logger, Prometheus registry, health monitor, metrics and probe server.                                                                                                                                                    |
| `modules/`                  | First-party modules in `community`, `logging`, `moderation`, `role-menus`, `roles`, `security`, and `utility`.                                                                                                                 |
| `apps/dashboard`            | SvelteKit SSR dashboard with Discord OAuth2 and PKCE, HMAC-signed sessions in Redis, CSRF and origin checks, and an RPC client.                                                                                                |

## Service composition

`createCoreServices()` builds the shared infrastructure: the Prisma client handle, the Redis-backed cache root (default namespace `lumi`), the invalidation bus, the permit repository, the config service, the scheduler, the database services, and the health monitor. `src/index.ts` creates the Discord client separately, then assembles `BotServices`, which adds the command registry, component registry, capability registry, shop perk registry, RPC route registry, module loader, module manager, add-on manager, and data-lifecycle service. Core handlers receive `BotServices`.

Modules never receive `BotServices`. `servicesForModule()` projects a `ModuleServices` view: it swaps in a module-scoped logger, creates the `mod:<name>` cache namespace, creates module paths under `data/modules/<name>`, binds capabilities, shop entries, and modlog cases to the module name, and wraps `module_data` as `ScopedDataStore`. For add-ons, the projection also replaces `db` with `{ cache }`, so the add-on can reach the shared Redis facade but not a Prisma client.

`ModuleHost.attach()` registers listeners, cron tasks, component handlers, declarative RPC routes, and commands, and records one disposer per registration. `detach()` runs those disposers and removes the module's commands, components, capabilities, shop entries, RPC routes, and shared modlog case types.

## Cache layers

`@lumi/cache` serves reads from three places in order:

1. **L1 LRU** in process memory, capped per cache instance and bounded by `TTL.cacheL1` (5 seconds). An entry can carry its own shorter expiry.
2. **L2 Redis**, written with ±10% TTL jitter so entries do not expire in lockstep. Failures trip a circuit breaker after 5 errors; while open, reads fall through to the loader for 30 seconds instead of failing the caller.
3. **Loader**, coalesced per key by a generation-guarded single flight. A null result is cached for `TTL.cacheNegative` (15 seconds) unless the caller sets `negativeTtlMs`.

`ConfigService` stores guild settings in the `config` namespace and invalidates one guild key per mutation. Permit chains live in the `permits` namespace. `moduleData` adds its own layer: versioned Redis keys, an in-process LRU of up to 4096 entries with a 10-second budget, and an `inflight` map, with a version counter per guild, module, and target bumped on every mutation.

Invalidation publishes fully qualified keys on `lumi:invalidation`. `Cache.set()` and `Cache.delete()` publish the keys they touch; `ConfigService`, `ModuleManager`, and the permit repository publish theirs. Each replica drops the matching L1 entries and discards in-flight fills for those keys. A subscriber that reconnects triggers a resync callback.

## PostgreSQL and Redis topology

PostgreSQL holds `Guild`, `GuildModule`, guild settings JSON, permits and assignments, moderation cases, tickets, economy state, `module_data`, downloader repositories and installed add-ons, and the durable scheduler table. Compose pins `postgres:18-alpine`; Prisma migrations live in `packages/db/prisma/migrations` and run through the one-shot `migrate` service.

The pool size comes from `DATABASE_POOL_SIZE` (default 10) and is passed to `pg`. `module_data` uses a composite target key: `target_id` is `VARCHAR(191)`, `scope` is one of `guild`, `user`, or `global` with a check constraint tying it to `guild_id` nullability, and partial unique indexes enforce uniqueness for guild-scoped and non-guild rows.

Redis holds the L2 cache, the invalidation channel, distributed locks for module data and commands, scheduler cron locks, permission/cooldown counters, cluster heartbeat keys (`lumi:cluster:status:<id>` with a 30-second TTL), cluster IPC request and reply channels, command-sync locks (`lumi:command-sync:*`), add-on auto-update state, the error store, and dashboard sessions and OAuth state.

## Module lifecycle

```mermaid
flowchart TD
  Discover["Discover manifest.json"] --> Validate["Validate schema, bot version, entry path"]
  Validate --> Sort["Topological sort by dependencies"]
  Sort --> Load["onLoad(services) returns disposers"]
  Load --> Attach["Attach commands, listeners, tasks, components, RPC routes"]
  Attach --> Enabled["Gate per guild on GuildModule"]
  Enabled -->|"reload"| Unload["onUnload, run disposers"]
  Unload --> Load
```

Bundled discovery walks `modules/` up to four directory levels and skips dot-directories, `node_modules`, and `data`. Add-on discovery is flat: only direct children of `data/addons/`. A duplicate module name is logged and the later copy is skipped. A manifest that fails validation, a module outside its `minBotVersion` / `maxBotVersion` range, a missing dependency, a conflict, or a throwing `onLoad` is a load failure; `loadAll()` collects failures and throws `ModuleLoadError`, and the process exits.

`GuildModule` is the only enablement record. Before any module loads, `guildSync` inserts missing rows using `defaultEnabled` (security modules default to off), then seeds the loader with known guilds, known modules, and explicit disabled rows. A guild the loader has not seen is fail-closed. Commands, components, listeners, and RPC routes check the same projection.

`reload()` snapshots the manifest and definition, runs `onUnload` and the disposers, then loads the new definition. If the new `onLoad` throws, the previous definition is loaded again; if that also fails, the module is removed from the runtime. A module's `onLoad` has 30 seconds by default.

## Command dispatch and policy

Slash commands enter through `dispatch.ts`; prefix commands enter through `prefix.ts`. Both call `runCommandGuards()` before `execute`:

- Guild and owner checks, panic and module locks.
- Command policy: server-wide and per-channel disabled lists (`name` or `<module>.*`), ignored channels and channel kinds. Admin and owner commands cannot be disabled, and the guild owner and bot owners bypass the policy.
- `ownerOnly`, `requiresAdmin`, `requiredPermit`, `defaultMemberPermissions`, `userPermissions`, and `botPermissions`.
- A per-user, per-command cooldown and an optional concurrency slot, both backed by Redis when available.

Errors from module commands go to the module's `onCommandError`; returning `true` suppresses the default error card and error-store record. Non-ephemeral replies can be auto-deleted after a configured delay except in ticket, verification, and modlog channels.

Command registration is per guild. `src/core/commandSync.ts` builds each guild's payload from the loaded modules, skips guilds owned by another shard, takes a Redis lock per guild, and deduplicates calls made within five seconds. Only cluster 0 clears stale global commands, because a global command set would apply to guilds where a module is disabled.

## Scheduling

`DistributedScheduler` runs cron jobs once per cluster: each job name is prefixed with `CLUSTER_ID` and guarded by a Redis lock for one minute, so replicas inside a cluster cannot run the same minute twice. Handlers must iterate only the guilds their own process can see. Module `tasks` are registered as `<module>:<name>` and removed on unload.

Durable jobs are rows claimed with a lease from PostgreSQL. A handler may finish, reschedule with a delay or a new payload, ignore the attempt, or throw. Crashes and expired leases return the job to the queue, and retries use exponential backoff up to five attempts by default. The scheduler claims overdue jobs at start.

## Dashboard and RPC flow

The dashboard loads guild settings, cases, and module state directly from PostgreSQL for read paths, and calls the bot for anything that depends on live Discord state or must be applied by the running process. Every dashboard API request carries `Authorization: Bearer <RPC_INTERNAL_TOKEN>`; the bot also accepts probe requests from loopback sockets when no token is configured.

Guild-scoped mutations also carry `actorId`. The bot fetches the member, accepts bot owners immediately, and otherwise requires Manage Server or an admin permit through `hasAdminAccess`. A valid bearer token alone does not authorize a guild change.

| Dashboard area                      | Data source                                                      |
| :---------------------------------- | :--------------------------------------------------------------- |
| Guild list and guild layout         | Discord OAuth guild list, `Guild` table, `GuildModule` rows      |
| Modules, settings, features         | RPC module catalog, state, and config routes                     |
| Permits                             | RPC permit routes                                                |
| Cases, appeals, restrictions, audit | RPC moderation routes under `/api/v1/guilds/:guildId/moderation` |
| Tickets, economy, logs, music       | Module-owned RPC routes                                          |
| Security                            | RPC panic, verification, and backup routes                       |
| Add-ons                             | RPC add-on routes, bot-owner only                                |
| Stats                               | PostgreSQL aggregates and RPC status                             |
| Verification page                   | Unauthenticated; proxies token lookup and completion to the bot  |

The RPC router adds a Redis-backed rate limit (300 requests per 60 seconds by default) and answers `429 rate_limited` when a caller exceeds it. Request bodies are limited to 128,000 bytes and 10 seconds; the server has a 30-second request timeout and a 10-second header timeout.

## Moderation subsystems

The moderation module now carries four related subsystems:

- **Appeals**: an appealable case type (ban, kick, timeout, quarantine, voice mute, softban) can open a private thread in the configured appeals channel, with a cooldown and a recorded status. Staff uphold, reduce, or revoke the punishment; a reduced punishment is recorded as a new case.
- **Restriction roles**: `/restrict` and `/unrestrict` assign per-type roles for attachments, embeds, emoji, voice, and threads, with expiry sweeping and `/restriction-roles` to bind a role to each type.
- **Audit reconciliation**: an optional cron task compares recent cases with audit-log entries and reports actions without cases, cases without actions, and executor mismatches.
- **Case lifecycle**: cases keep numbering, expiry, close state, and modlog cards; `/case view` and `/case edit` read and amend them.

## Observability and shutdown

`@lumi/observability` serves `/metrics`, `/healthz`, and `/readyz` with `METRICS_HOST` and `METRICS_PORT`. The bot registers health checks for PostgreSQL, Redis, the gateway, loaded modules, the cache round trip, and the scheduler. `/readyz` returns 503 while the process is draining.

On `SIGINT` or `SIGTERM`, the shutdown coordinator flips the drain flag, stops the metrics server and RPC listener, waits for scheduler jobs, detaches and unloads modules, closes the cache and invalidation bus, destroys the Discord client, closes the database pool, and closes Redis. Steps run in reverse registration order with a `SHUTDOWN_TIMEOUT_MS` budget; a second signal exits immediately.
