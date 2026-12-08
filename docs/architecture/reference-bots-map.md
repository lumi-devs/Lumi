# Reference Bot Architectures Map

Lumi v2's architecture synthesizes battle-tested patterns from three full reference repositories in `refs/`—**YAGPDB**, **CorwinDev/Discord-Bot**, and **Red-DiscordBot**—alongside Sapphire/Skyra framework patterns documented in `agents/research/`.

---

## 1. Repository Comparison Matrix

| Dimension                  | YAGPDB (`refs/yagpdb`)                                           | CorwinDev/Discord-Bot (`refs/Discord-Bot`)     | Red-DiscordBot (`refs/Red-DiscordBot`)                 | Lumi v2 (`lumi-v2`)                                                     |
| :------------------------- | :--------------------------------------------------------------- | :--------------------------------------------- | :----------------------------------------------------- | :---------------------------------------------------------------------- |
| **Language / Runtime**     | Go                                                               | Node.js (CommonJS, `discord.js` v14)           | Python (`discord.py`)                                  | TypeScript / Bun monorepo (`discord.js` v14)                            |
| **Database**               | PostgreSQL (`sqlboiler`)                                         | MongoDB (Mongoose)                             | JSON files or PostgreSQL (`BaseDriver`)                | PostgreSQL 18+ (Prisma ORM, versioned migrations)                       |
| **Caching**                | `ccache` L1 + `rcache` + `cacheset` singleflight + Redis pub/sub | `ts-cache-mongoose` (in-memory 60s LRU)        | `WeakValueDictionary` + `Config` caches                | L1 LRU + L2 Redis + singleflight + circuit breaker + pub/sub            |
| **Module / Plugin Model**  | Go `Plugin` interfaces compiled into binary                      | Dynamic file loaders mutating `client`         | `CogManager` + `load_extension` with rollback          | Topological DAG `ModuleLoader` + `manifest.json` + `loadOne`            |
| **Third-Party Extensions** | None (monolithic plugins)                                        | None                                           | Git-backed `Downloader` + `info.json` + commit pinning | `isomorphic-git` `AddonManager` + AST/import validator + commit pinning |
| **Web & RPC**              | Embedded `goji.io` web CP + internal REST API                    | Webhook alerts only                            | `aiohttp` JSON-RPC (`127.0.0.1`, `COG__METHOD`)        | SvelteKit SSR dashboard + Bearer/loopback HTTP RPC                      |
| **Permissions**            | Role/channel command overrides                                   | `checkPerms` / `checkBotPerms` bitfield checks | `PrivilegeLevel` + `Requires` + `IssueDiagnoser`       | Numbered `Permit` chains + `explainPermit` + declarative preconditions  |
| **Health & Shutdown**      | `/metrics`, `AcceptingRequests` drain flag, shard tracker        | Shard lifecycle webhook alerts                 | Graceful cog unload + RPC cleanup                      | `/healthz`, `/readyz` + drain flag, `/metrics`, shard telemetry         |

---

## 2. `refs/yagpdb` (Go) — Structural Map

```text
refs/yagpdb/
├── cmd/
│   ├── yagpdb/main.go             # Single-binary entrypoint registering ~40 plugins (-bot, -web, -feeds, -all)
│   ├── shardorchestrator/main.go  # Multi-node shard supervisor (Redis node registry + :7448 status API)
│   └── capturepanics/main.go      # Child panic wrapper
├── common/
│   ├── run/run.go                 # Process lifecycle coordinator & SIGINT/SIGTERM graceful shutdown
│   ├── plugins.go                 # PluginInfo & PluginWithCommonRun interfaces
│   ├── cache.go                   # Redis GET/SET helpers + ccache L1 LRU
│   ├── coreserverconf.go          # rcache (1m TTL) for hot guild config reads
│   ├── cacheset/cacheset.go       # Singleflight (sync.Cond) multi-slot typed cache + Prometheus metrics
│   ├── featureflags/              # 10-way sharded guild flag cache + Redis SMEMBERS BatchInitCache
│   ├── pubsub/                    # Persistent Redis SUBSCRIBE loop + FilterFunc + built-in evictions
│   ├── multiratelimit/            # Keyed token-bucket rate limiter
│   ├── internalapi/               # Internal HTTP RPC server
│   └── prom/                      # Prometheus /metrics server with port-range scanning
├── bot/
│   ├── bot.go, discordevents.go   # dshardmanager + dstate in-memory state tracker
│   ├── eventsystem/               # 3-phase ordered pipeline (SyncPreState -> SyncPostState -> AsyncPostState)
│   ├── shardmemberfetcher/        # Negative-cached member lookups
│   ├── readytracker.go            # Per-shard READY/RESUME readiness state
│   └── metrics.go                 # Shard status, guild, and member gauges
├── web/                           # goji.io muxes, OAuth2 + Redis CSRF state, Origin/Sec-Fetch-Site guard, Stop() drain
└── <feature>/                     # 35+ self-contained plugins (automod, moderation, customcommands, tickets, etc.)
```

**Patterns adopted in Lumi v2:**

- **Separate `/readyz` + `/healthz` + drain flag**: `packages/observability/src/server.ts` and `src/index.ts` separate process liveness from readiness and flip a drain flag at the start of shutdown.
- **Batched startup cache warming + pub/sub sync**: `src/core/guildSync.ts` batch-loads `GuildModule` rows in a single query on `clientReady`, and `InvalidationBus` broadcasts `"config"` and `"modules"` evictions across replicas.
- **Origin / `Sec-Fetch-Site` defense-in-depth**: `apps/dashboard/src/hooks.server.ts` enforces cross-origin checks on mutating HTTP requests alongside `_csrf` form tokens.
- **Singleflight + negative caching**: `packages/cache/src/cache.ts` coalesces concurrent misses and negatively caches misses with bounded TTLs.

---

## 3. `refs/Discord-Bot` (CorwinDev/Discord-Bot, Node.js) — Structural Map

```text
refs/Discord-Bot/
├── src/
│   ├── index.js                   # Discord.ShardingManager spawner + shard lifecycle webhooks
│   ├── bot.js                     # Per-shard Discord.Client + Kazagumo/Shoukaku Lavalink + Mongoose connect
│   ├── config/                    # Static bot, emoji, changelog, and webhook configs
│   ├── database/
│   │   ├── connect.js             # ts-cache-mongoose (60s TTL, 5000 max entries)
│   │   └── models/                # 65+ Mongoose schemas
│   ├── handlers/
│   │   ├── loaders/               # commands.js & event.js dynamic directory loaders
│   │   ├── functions/             # client-mutating checkPerms/checkBotPerms/checkUserPerms, loadSubcommands
│   │   ├── components/embed.js    # Standardized error/success embed helpers
│   │   └── security/, games/      # Self-registering feature listeners
│   ├── interactions/              # Top-level slash & context menu definitions
│   ├── commands/                  # Subcommand implementations by domain
│   ├── events/                    # Discord events + errorCreate.js (10-char error code + webhook)
│   └── music/                     # Lavalink playback event handlers
```

**Patterns adopted in Lumi v2:**

- **Declarative `botPermissions` / `userPermissions` preconditions**: Commands can declare required Discord `PermissionResolvable[]` flags checked before execution in `src/core/dispatch.ts` and `src/core/prefix.ts`, surfacing exact missing permission names.
- **Shard & gateway lifecycle telemetry**: `src/core/clientEvents.ts` monitors `shardError`, `shardDisconnect`, `shardReconnecting`, and `shardResume` events with structured logging and `ErrorStore` capture.

---

## 4. `refs/Red-DiscordBot` (Python) — Structural Map

```text
refs/Red-DiscordBot/
├── redbot/
│   ├── __main__.py, setup.py      # CLI entrypoint & instance bootstrap
│   ├── core/
│   │   ├── bot.py                 # Red(GroupMixin, RPCMixin, AutoShardedBot): load_extension rollback, cog_add/remove
│   │   ├── _cog_manager.py        # Cog discovery path priority (install > temp > user > core)
│   │   ├── _downloader/           # Git Repo manager, info_schemas.py, commit pinning, shared-lib installs
│   │   ├── config.py, _drivers/   # Scoped ConfigCategory (GLOBAL/GUILD/USER/MEMBER) + Json/Postgres drivers
│   │   ├── _rpc.py                # aiohttp JSON-RPC bound to 127.0.0.1 with COG__METHOD auto-deregistration
│   │   ├── commands/requires.py   # PrivilegeLevel + PermState ChainMap evaluation
│   │   └── _diagnoser.py          # IssueDiagnoser synthetic-context permission/check tree
│   ├── cogs/                      # 20 bundled cogs (admin, mod, modlog, permissions, downloader, economy, etc.)
│   ├── pytest/                    # Reusable pytest plugin & fixtures for cog authors
│   └── _update/                   # Self-updater & cog compatibility checker
├── schema/                        # JSON Schemas for red_cog & red_cog_repo
└── docs/                          # 4-tier Sphinx docs (install, user cog guides, framework ref, incompatible changes)
```

**Patterns adopted in Lumi v2:**

- **Atomic module reload rollback**: `ModuleLoader.reload()` snapshots `(manifest, definition, disposers)` before unloading and restores the previous working module if `onLoad()` throws.
- **Manifest version gating & EUD statements**: `ModuleManifestSchema` supports `minBotVersion`, `maxBotVersion`, and `endUserDataStatement` alongside `apiVersion: 3`.
- **Untrusted addon quarantine & commit pinning**: `packages/downloader/` validates imports via static scanning, blocks vendored `package.json` and dangerous builtins, installs dependencies with `--ignore-scripts --no-save`, and pins commits.
- **Four-tier documentation hierarchy**: `docs/` separates Operations, Architecture, Developer Guides, and Version Guarantees.
