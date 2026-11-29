# System Architecture Overview

Lumi v2 is a Bun-workspace monorepo separating the **Discord bot daemon** (`src/`), **shared infrastructure packages** (`packages/*`), **toggleable feature modules** (`modules/*`), and the **SvelteKit management dashboard** (`apps/dashboard`).

---

## 1. High-Level Topology

```mermaid
flowchart LR
  Discord["Discord Gateway & REST"] <--> Bot["Lumi Bot Daemon (src/index.ts)"]
  Bot -->|"L1 LRU + Singleflight"| Cache["@lumi/cache"]
  Cache -->|"L2 + Circuit Breaker"| Redis["Redis 8+ (Cache, Locks, Pub/Sub)"]
  Cache -->|"L3 Miss"| PG["PostgreSQL 18+ (Prisma ORM)"]
  Bot -->|"Port 9090"| Obs["/healthz /readyz /metrics"]
  Dash["SvelteKit Dashboard (apps/dashboard)"] <-->|"HTTP RPC :8091 (Bearer + Loopback)"| Bot
  Dash <-->|"SSR / Auth / Config Writes"| PG
  Dash <-->|"Sessions / Rate Limits / Pub/Sub"| Redis
```

---

## 2. Monorepo Workspace Layout

| Path | Role |
| :--- | :--- |
| `src/` | Bot entrypoint (`index.ts`), `ServiceContainer`, command dispatch (`dispatch.ts`, `prefix.ts`), guild/command sync, HTTP RPC server, and admin panel router (`src/admin/panel/`). |
| `packages/module-runtime` | `ModuleManifestSchema`, topological DAG `ModuleLoader`, dependency/conflict validation, `loadOne`/`loadAll`/`reload`/`unload`, and per-guild enablement state. |
| `packages/module-kit` | Public SDK for modules and addons (`defineModule`, `createScopedDataStore`, `tryWithLock`, `CommandDefinition`, `ModuleServices`). |
| `packages/downloader` | `isomorphic-git` repository manager, static import/AST validator, SSRF host guard, `bun add --ignore-scripts --no-save` runner, and atomic staging/rollback. |
| `packages/cache` | Tiered L1 LRU + L2 Redis cache with generation-based singleflight coalescing, Redis circuit breaker, ±10% L2 TTL jitter, and negative caching. |
| `packages/redis` | `ioredis` client wrapper, collision-safe key builders (`createKeys`), `DistributedLock`, and `InvalidationBus` pub/sub. |
| `packages/db` | Prisma ORM client, `CacheFacade`, and domain repositories (`moduleData`, `economy`, `stats`, `tickets`, `security`, `utility`). |
| `packages/permits` | Numbered permit chains, wildcard/scoped node evaluation (`explainPermit`), role/user assignments, schedules, conditions, and JSON import/export. |
| `packages/cron` & `packages/scheduler` | Zero-dependency 5-field Vixie cron parser (`@lumi/cron`) and distributed Redis-locked task scheduler (`DistributedScheduler`). |
| `packages/ui` | Components V2 card system (`ContainerBuilder`, `makeCard`, `makeInfoCard`, `makeSuccessCard`, `makeErrorCard`, `makeWarningCard`, `ephemeralCard`). |
| `packages/observability` | Prometheus metrics registry (`prom-client`) and HTTP probe server (`/metrics`, `/healthz`, `/readyz`). |
| `packages/foundation` | Shared `AppError`, `errorMessage`, `Logger`, and snowflake/ID validation helpers. |
| `modules/` | 25 first-party modules across `community`, `logging`, `moderation`, `role-menus`, `roles`, `security`, and `utility`. |
| `apps/dashboard` | SvelteKit SSR web dashboard with Discord OAuth2 + PKCE, HMAC sessions, CSRF + `Origin`/`Sec-Fetch-Site` protection, and RPC client. |

---

## 3. Caching & Invalidation Architecture

1. **L1 In-Memory LRU**: Sub-millisecond synchronous reads with bounded capacity, generation-guarded singleflight (`loadGenerations`) to prevent stale overwrites, and negative caching (`defaultNegativeTtlMs`) to absorb missing keys.
2. **L2 Redis + Circuit Breaker**: Distributed cache with ±10% TTL jitter to prevent synchronized expirations. When Redis is unavailable, `CircuitBreaker` trips open and fails open to the L3 loader without crashing hot-path event handlers.
3. **Pub/Sub Invalidation (`InvalidationBus`)**: Mutations in `ConfigService`, `ModuleManager`, `PermitRepository`, and `Cache.set()` publish exact-key/namespace invalidations (`"config"`, `"modules"`, `"permits"`) so all replicas evict L1 immediately.

---

## 4. Module Runtime & Lifecycle

```mermaid
flowchart TD
  Discover["Discover manifest.json"] --> Validate["Validate Schema & Bot Version Bounds"]
  Validate --> Sort["Topological DAG Sort (dependencies)"]
  Sort --> Load["onLoad(services) -> Disposer[]"]
  Load --> Attach["Attach Commands, Listeners, Cron Tasks, Admin Panel"]
  Attach --> Active["Active per GuildModule.enabled"]
  Active -->|"reload()"| Snapshot["Snapshot Previous State"]
  Snapshot -->|"onLoad() throws"| Rollback["Restore Previous Module"]
```

- **No privileged core modules**: Always-on core behavior lives in `src/`. Every module under `modules/` or `data/addons/` is toggleable per guild via `GuildModule`.
- **Single source of truth**: `GuildModule` in PostgreSQL is authoritative; module config JSON never stores a duplicate `enabled` flag.
- **Graceful shutdown**: On `SIGINT`/`SIGTERM`, `src/index.ts` marks `/readyz` as draining (`setDraining(true)`), awaits in-flight scheduler jobs, unloads modules in reverse topological order, disconnects Discord, and closes Postgres/Redis connections.
