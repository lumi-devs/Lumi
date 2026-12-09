# Architecture

Lumi v2 is a Bun monorepo with one bot process, reusable packages, and a separate
SvelteKit dashboard. This page maps the layout, boot order, process model, and
dashboard RPC boundary.

## Layout

```
src/                      deployable process: entry, composition root, dispatch,
                          built-in commands, Lumi control panel
  core/                   client options, lifecycle, interaction/prefix dispatch,
                          built-in commands, RPC control server, service wiring
  admin/                  module management, config, /lumi panel
modules/                  bundled feature modules grouped by category
  <category>/<module>/    manifest.json + entry + feature files
  shared/                 non-module helpers (no manifest)
packages/permits/         Built-in: permit evaluation, time-based, conditions
packages/cache/           L1 LRU + Redis L2 cache, codec, single-flight
packages/redis/           ioredis client, keys, TTLs, invalidation bus, locks
packages/db/              Prisma schema, client, repositories
packages/module-contracts/ type-only module and add-on surface
packages/module-kit/      runtime module SDK, guards, locks, helpers, testing
packages/module-runtime/  discovery, manifest validation, loader, lifecycle
packages/addon-kit/       add-on SDK over the module surface
packages/downloader/      git repository manager, addon validation, installs
packages/cron/            standalone 5-field cron parser, schedule validation, timezone matching
packages/ui/              card builders, palette, layout helpers
packages/observability/   pino logger, Prometheus registry, metrics, /metrics + /healthz
packages/scheduler/       per-replica cron with cluster-scoped Redis locks and durable one-off leases
apps/dashboard/           SvelteKit SSR dashboard and verify page
```

## Three workspace roots, three responsibilities

- `src/` — the process. It wires dependencies, owns the lifecycle, and provides the
  root `/lumi` frame for permits, module settings, and addons; it is never
  imported by anything else.
- `modules/*` — first-party product features grouped into category directories;
  each module directory holds one toggleable module with its own manifest.
  Bundled modules are loaded by the module runtime at boot, exactly like addons,
  and may not import the app. Interactive module UI is registered through
  `components` on the module definition; there is no central dispatch to module
  admin files. UI grouping comes from the optional manifest `category`,
  independent of the directory layout.
- `packages/*` — reusable libraries with narrow, declared dependencies. They
  never import the app or bundled modules.

## Built-in Services vs Toggleable Modules

**Built-in Services** (always running, non-disableable):

- `src/core/` — Gateway, lifecycle, interaction/prefix dispatch, built-in
  commands, RPC control server, service wiring
- `src/admin/` — Module management, config, `/lumi` panel, owner commands

**Toggleable Modules** (enable/disable per guild via `/lumi` → Modules).
Every module directory under `modules/<category>/<module>/` toggles
independently.

- `community-*` — `leveling` (XP, ranks, voice XP, role rewards, leaderboards),
  `economy` (currency, banking, rewards, shop), `stats` (message/voice/member
  tracking and cards), `tickets` (private-thread ticket panels), `audio`
  (NodeLink/Lavalink music), `quote` (message quotes)
- `logs` — message, edit, delete, voice, moderation logging
- `mod` — case-backed ban, kick, timeout, warn, purge, notes,
  lockdown, quarantine, softban, voice mute
- `role-menus` — button/select/reaction role menus
- `roles-*` — `autorole`, `bulkrole`, `voiceroles`, `stickyroles`
- `security-*` — `antinuke`, `automod`,
  `autorecovery`, `backups`, `join-gate`, `panic`, `verification`
- `utility-*` — `afk` (AFK status + mention replies), `nick` (nickname changes
  with hierarchy checks), `tempvc` (join-to-create voice channels), `info`
  (avatar, banner, whois, serverinfo, `/info user|channel|role|emoji`),
  `reminders`, `snipe` (deleted/edited message cache)

## Dependency direction

```
cron              (Intl; zero dependencies)
observability     (pino, prom-client)
redis             (ioredis) <- scheduler, permits
db                (prisma, pg) <- downloader
permits           (discord.js, prisma) <- src
scheduler         (cron, observability, redis) <- src
module-contracts  (type-only surface) <- module-kit, module-runtime
module-kit        (discord.js) <- module-runtime <- downloader
ui                (discord.js, canvas)
cache             (devalue, observability) <- src

all packages <- src
```

Rules:

- `observability` and `cron` import no other Lumi package.

- `cache`, `db`, `redis`, `scheduler`, `permits`, `observability` and `ui`
  never import `src` or `modules`.
- `module-runtime` and `downloader` never import `src` or `modules`.
- Only `src` constructs services and owns the process lifecycle.
- Built-in services live in `src/` and are non-disableable.
- Toggleable modules live in `modules/<category>/<module>/` and are ordinary
  modules: discovered, validated, toggleable, reloadable. Bundled modules and
  add-ons share the same manifest and loader contract.

## Boot order

The exact wiring lives in `src/index.ts`; see [services.md](./services.md) for the
service contracts and the projection rule. In order:

1. `src/index.ts` creates and connects the Redis client (`redisOptionsFromEnv()`),
   starts the cluster registry and IPC, installs signal handlers, connects the
   database, then creates the Discord client. (The logger is created when
   `@lumi/observability` is imported, before boot.)
2. `createCoreServices()` builds the invalidation bus, the cache namespaces, the
   `ConfigService`, the `PermitRepository`, the cluster-scoped distributed
   scheduler, the health monitor, and the `@lumi/db` service tree. Postgres,
   Redis, gateway, module, cache, and scheduler checks are registered on the
   monitor and surface through `/healthz`.
3. The module loader gets the bundled (`modules`) and add-on (`data/addons`)
   roots. The command registry, component registry, capability registry, RPC
   route registry, shop registry, command sync, module manager, and guild sync
   are constructed, then the single `BotServices` object and `ModuleHost`.
4. The RPC control server starts from `createRpcRouter()`
   (`/healthz`, `/ready`, `/readyz`, `/api/v1/...`); the metrics server starts
   on `METRICS_PORT` unless `METRICS_ENABLED=false` (`/metrics`, `/healthz`).
5. Built-in commands are registered with `module: null`; `loader.discover()`
   reads manifests; `host.load()` resolves dependencies, imports entries, runs
   `onLoad`, attaches listeners, registers commands, components, RPC routes,
   and tasks, and syncs guild commands only once the client is ready.
6. `addons-autoupdate` and `module-data-retention` jobs are registered on the
   scheduler.
7. `registerClientEvents()` wires Discord event handlers, then `client.login()`
   runs.
8. On ready: every guild record is synced, module enablement is re-seeded,
   slash commands are registered per guild, the scheduler starts, and module
   `onReady` hooks run.
9. `createShutdownCoordinator()` has been collecting teardown steps since Redis
   connected; signal handlers are installed right after cluster IPC starts, and
   `main().catch` runs the same teardown before exiting.

## Process model

One process per replica, no separate orchestrator. Each replica owns an explicit
shard slice (`SHARDS=…`) and a unique `CLUSTER_ID`; scale by adding replicas.
The cache is multi-replica ready: every write invalidates
Redis and publishes the exact keys; subscribers clear their local LRU and mark
in-flight loads stale. No process-local assumption is required for correctness.

## Multi-replica Fleet

- Every replica is identical: it connects its own shard slice, publishes a
  heartbeat row in Redis, and exposes token-guarded HTTP health and status
  endpoints.
- Cross-replica control goes through Redis (`ClusterIpc` pub/sub:
  `GET_GUILD_INFO` and other actions) plus cluster status rows
  (`ClusterRegistry`).
- Scheduler cron jobs and their locks are cluster-scoped, so each replica
  advances its own shard set every minute instead of one replica winning
  globally. Durable one-off jobs in `scheduled_jobs` are leased with
  `FOR UPDATE SKIP LOCKED`, so exactly one replica runs each job.
- Command sync is shard-aware: only the owning shard registers a guild's
  commands, only cluster `0` on shard `0` clears the stale global set, and short
  Redis locks prevent restart/reconnect registration storms.
- Error records are deduplicated by fingerprint (name + normalized message + top
  frame), capped by an LRU index, and optionally alerted once per fingerprint
  cooldown through `ERROR_WEBHOOK_URL`.
- There is no manager process; deployment tooling (Compose, systemd, Kubernetes)
  is responsible for starting, restarting, and rolling replicas.

## Dashboard ↔ Bot Communication (RPC)

The web dashboard (`apps/dashboard`) is a **separate SvelteKit process** that does not
connect to Discord and does not query the database for live data. It communicates
exclusively through the bot's **internal RPC control server** (default `127.0.0.1:8091`).

### Why RPC instead of direct DB access

- **Single source of truth for live state**: The bot holds guild cache, member
  state, loaded modules, and command registrations in memory. The database is
  only for durable config; live state lives in the bot process.
- **Dynamic node catalog**: Permit nodes come from loaded module commands
  (`requiredPermit`), built-in permits, and custom permits. Only the bot knows
  which modules are loaded and what nodes they expose.
- **Decoupled deployments**: Dashboard can be updated/restarted independently.
  Bot can run without dashboard; dashboard can run without bot (with cached data).
- **Security**: The listener binds to `127.0.0.1` by default. Every route except
  the `/healthz`, `/ready` and `/readyz` probes requires `RPC_INTERNAL_TOKEN`
  unless the request socket is loopback; a token is mandatory for container or
  remote deployments. Each caller gets a bounded fixed-window rate limit
  (`429` + `Retry-After` + `X-RateLimit-*`).
- **Credential split**: The dashboard uses only `RPC_INTERNAL_TOKEN`. It never
  holds the bot token; Discord guild, role, channel and member reads are served
  by the bot over RPC.

### RPC Endpoints

| Endpoint                                          | Auth   | Purpose                                                                            |
| ------------------------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| `GET /healthz`                                    | —      | Liveness + dependency checks                                                       |
| `GET /ready`                                      | —      | Readiness (Discord gateway ready)                                                  |
| `GET /api/v1/status`                              | Bearer | Bot identity, guild/user counts, cluster count, loaded modules                     |
| `GET /api/v1/permits/nodes?guild_id=`             | Bearer | Dynamic node catalog (built-ins + module commands + custom)                        |
| `GET /api/v1/guilds/:id`                          | Bearer | Live guild info (name, icon, member count, cross-shard IPC fallback)               |
| `GET /api/v1/guilds/:id/roles`                    | Bearer | Guild roles for config pickers and target validation                               |
| `GET /api/v1/guilds/:id/channels`                 | Bearer | Guild channels for config pickers and target validation                            |
| `GET /api/v1/guilds/:id/members/:userId`          | Bearer | One member display profile                                                         |
| `GET /api/v1/guilds/:id/modules`                  | Bearer | Loaded module catalog (manifest metadata, config fields, per-guild enabled state)  |
| `POST /api/v1/guilds/:id/modules/:module/state`   | Bearer | Apply a module enable/disable change to the running bot (`{ "enabled": boolean }`) |
| `DELETE /api/v1/guilds/:id/modules/:module`       | Bearer | Remove a stale `GuildModule` row for an unloaded module                            |
| `POST /api/v1/guilds/:id/settings`                | Bearer | Merge and Zod-validate one module config (`{ module, patch, actorId }`)            |
| `POST /api/v1/guilds/:id/settings/core`           | Bearer | Save prefix, `enforcePermits`, and log channels                                    |
| `DELETE /api/v1/guilds/:id/settings/:module`      | Bearer | Reset one module config to schema defaults                                         |
| `POST /api/v1/guilds/:id/config/invalidate`       | Bearer | Delete the bot's cached guild config key                                           |
| `POST/PATCH/DELETE /api/v1/guilds/:id/permits...` | Bearer | Create, edit, delete permits and assignments                                       |
| `GET/POST /api/v1/guilds/:id/logs/config`         | Bearer | Read or save the logging module config                                             |
| `GET/POST /api/v1/guilds/:id/economy/...`         | Bearer | Economy state, leaderboard, and audited adjustments                                |
| `GET/POST /api/v1/guilds/:id/tickets/...`         | Bearer | Ticket close, reopen, claim, assign, and SLA reads                                 |
| `GET/POST /api/v1/guilds/:id/moderation/...`      | Bearer | Case search/detail/archive, appeals, reconciliation, restrictions                  |
| `GET/POST /api/v1/guilds/:id/role-menus/...`      | Bearer | Role-menu CRUD, option CRUD, post, and refresh                                     |
| `GET/POST /api/v1/guilds/:id/security/panic`      | Bearer | Panic state, start, and end                                                        |
| `GET/POST/DELETE /api/v1/guilds/:id/backups/...`  | Bearer | Backup preview, restore, and delete                                                |
| `GET/POST /api/v1/guilds/:id/audio...`            | Bearer | Audio stats and transport controls                                                 |
| `GET/POST /api/v1/verification/:token...`         | Bearer | Web verification renderer and completion                                           |
| `GET /api/v1/addons`                              | Bearer | Add-on repositories, candidates, installed modules, and auto-update state          |
| `POST /api/v1/addons/repos`                       | Bearer | Clone and register a repository                                                    |
| `DELETE /api/v1/addons/repos/:name`               | Bearer | Remove a repository and its modules                                                |
| `POST /api/v1/addons/repos/:name/update`          | Bearer | Fetch and update unpinned add-ons from a repository                                |
| `POST /api/v1/addons/install`                     | Bearer | Install a module from a registered repository                                      |
| `DELETE /api/v1/addons/modules/:name`             | Bearer | Uninstall an add-on module                                                         |
| `POST /api/v1/addons/modules/:name/pin`           | Bearer | Pin or unpin an add-on module                                                      |

The full endpoint contract, actor rules, and error codes are in
[rpc-and-dashboard-contracts.md](./rpc-and-dashboard-contracts.md). Add-on
operations are owner-only in the dashboard. The dashboard never reads
`data/addons`; cloning, file materialization, validation, and mounting happen in
the bot process.

### Dashboard Data Flow

1. User visits `/guilds/:id/permits` on dashboard
2. Dashboard `load()` calls `fetchPermitNodes(guildId)` → `GET /api/v1/permits/nodes?guild_id=...`
3. Bot's `createPermitNodesHandler` calls `permitNodeCatalog(permits, moduleLoader, guildId)`:
   - Built-in permit nodes (from `@lumi/permits` constants)
   - All loaded module command `requiredPermit` nodes + namespace wildcards
   - Existing custom permit nodes from DB (via `PermitRepository.listPermits`)
4. Dashboard renders multi-select with all available nodes
5. On create, the dashboard POSTs the selected nodes to its action, which calls
   the bot's permit RPC; the bot validates the actor and writes the permits
6. The bot's `PermitRepository` invalidates its cache by exact key; the next
   check sees the new permit

### Dashboard DB Usage

The dashboard reads Postgres directly for display data it can query without the
bot: guild settings, permits, module overrides, tickets and economy aggregates,
stats snapshots, backups, audit entries, and its own OAuth sessions. It sends
mutations to the bot over RPC so validation, module reload, command sync, and
cache invalidation happen once, in the process that owns the runtime.

The dashboard **never** treats Postgres as the source of live bot state: loaded
modules, guild/member cache, command registration, panic state, and all writes
other than the dashboard's own `AuditLog` row go through the bot.

## What was removed from v1

- i18n and the locale stack.
- Redis Cluster/Sentinel branches.
- The `core` module and the `essential`/`disableable` concept.
- The global `container` and dynamic imports inside repositories.
- Import-time Prisma/Redis construction.
