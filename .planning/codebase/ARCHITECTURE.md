---
last_mapped_commit: 4d34c808ec87eb592f64d289fabefa15995b0c56
last_mapped_at: 2026-11-30
---

<!-- refreshed: 2026-11-30 -->

# Architecture

**Analysis Date:** 2026-11-30

## System Overview

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                             Discord Clients & Web                           │
│     Discord Gateway (WebSocket)           Browser / Dashboard (HTTP)        │
└──────────────────┬──────────────────────────────────────┬───────────────────┘
                   │                                      │
                   ▼                                      ▼
┌──────────────────────────────────────┐  ┌───────────────────────────────────┐
│         Lumi Bot Core (`src/`)       │  │    Dashboard (`apps/dashboard/`)  │
│  - Gateway Listener (`gateway.ts`)   │  │  - SvelteKit 5 SSR & Endpoints    │
│  - Command Dispatch (`dispatch.ts`)  │  │  - OAuth2 Session (`session.ts`)  │
│  - RPC Server (`rpcRouter.ts`:8091)  │◄─┼─── Internal HTTP RPC Client       │
│  - Metrics Server (9090)             │  │  - Direct Discord REST (roles)    │
└──────────────────┬───────────────────┘  └─────────────────┬─────────────────┘
                   │                                        │
                   ▼                                        │
┌─────────────────────────────────────────────────────────┐ │
│        Module Runtime & First-Party Modules             │ │
│  - DAG Loader (`@lumi/module-runtime`)                  │ │
│  - Module SDK Contracts (`@lumi/module-kit`)            │ │
│  - 25+ Toggleable Modules (`modules/<cat>/<mod>/`)      │ │
└──────────────────┬──────────────────────────────────────┘ │
                   │                                        │
                   ▼                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                       Shared Infrastructure Packages                        │
│  - `@lumi/cache`       (Two-Tier L1 LRU + L2 Redis, devalue codec)          │
│  - `@lumi/permits`     (Dynamic RBAC node evaluation engine)                │
│  - `@lumi/db`          (Prisma client, DbHelpers, ScopedDataStore)          │
│  - `@lumi/redis`       (Pub/Sub invalidation bus, Redlock distributed lock) │
│  - `@lumi/ui`          (Components V2 card builders, palettes)              │
│  - `@lumi/scheduler`   (Distributed cron task scheduling)                   │
│  - `@lumi/audio`       (Shoukaku NodeLink / Lavalink client wrapper)        │
└──────────────────┬────────────────────────────────────────┬─────────────────┘
                   │                                        │
                   ▼                                        ▼
┌──────────────────────────────────────┐  ┌───────────────────────────────────┐
│        PostgreSQL Database           │  │            Redis Server           │
│  - Persistent configuration          │  │  - L2 cache values                │
│  - Audit logs, cases, leveling       │  │  - Pub/sub invalidation bus       │
│  - Generic `module_data` store       │  │  - Web sessions, locks            │
└──────────────────────────────────────┘  └───────────────────────────────────┘
```

## Component Responsibilities

| Component                    | Responsibility                                                                           | File                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------- |
| Bot Entry & Composition Root | Bootstraps Redis, DB, Discord client, loads modules, mounts services                     | `src/index.ts`                          |
| Gateway Listener             | Handles Discord WebSocket events, dispatches to event router                             | `src/core/gateway.ts`                   |
| Command Dispatcher           | Pre-execution permission checks, cooldowns, execution of slash/prefix commands           | `src/core/dispatch.ts`                  |
| RPC Router                   | Internal HTTP API for dashboard (health, permit nodes, module toggles)                   | `src/core/rpcRouter.ts`                 |
| Module Runtime               | Discovers, topologically sorts DAG dependencies, loads and unloads modules               | `packages/module-runtime/src/loader.ts` |
| Module Kit                   | Public SDK providing `defineModule`, `defineListener`, guards, and scoped data accessors | `packages/module-kit/src/index.ts`      |
| Admin Panel Router           | Interactive in-Discord control panel router for `/lumi`                                  | `src/admin/panel/registry.ts`           |
| Two-Tier Cache               | L1 in-memory LRU + L2 Redis cache with pub/sub invalidation and single-flight            | `packages/cache/src/cache.ts`           |
| Permit Evaluator             | Granular wildcard and schedule-based RBAC node evaluator                                 | `packages/permits/src/evaluator.ts`     |
| Database Helpers             | Scoped generic module data accessors, transactional operations, and Prisma repositories  | `packages/db/src/helpers/moduleData.ts` |
| Downloader                   | Clones, validates, pins, and updates external third-party addons                         | `packages/downloader/src/manager.ts`    |
| Web Dashboard                | SvelteKit server for guild management, module toggling, and verification                 | `apps/dashboard/src/hooks.server.ts`    |

## Pattern Overview

**Overall:** Modular Monolith with Inversion of Control (IoC), Dependency Injection via explicit service containers, and Event-Driven Asynchronous Dispatch.

**Key Characteristics:**

- **Explicit DAG Module Loading:** All first-party features and third-party addons are treated as toggleable modules with explicit JSON manifests declaring dependencies, requirements, and permissions.
- **Components V2 Only UI:** All user-facing Discord messages strictly use Discord Components V2 cards (`@lumi/ui`); traditional Discord embeds (`EmbedBuilder`) are banned.
- **Decoupled Architecture:** Modules never directly import `@prisma/client`, `@lumi/db`, or `@lumi/redis`. Access is strictly injected via `ModuleServices` (`services.helpers`, `services.cache`, `services.data`).
- **Single Enablement Source of Truth:** Module enablement is tracked in the `GuildModule` database table, never dual-tracked in JSON settings blobs.

## Layers

**Presentation Layer (Discord & Web):**

- Purpose: Interaction handling, slash commands, autocomplete, UI component interactions (buttons, selects, modals), and web HTTP pages.
- Location: `src/admin/panel/`, `modules/**/commands/`, `modules/**/admin.ts`, `apps/dashboard/src/routes/`
- Contains: Command definitions, interaction listeners, Svelte components, route handlers.
- Depends on: `@lumi/ui`, `@lumi/module-kit`, `@lumi/permits`
- Used by: End users, server administrators.

**Application & Dispatch Layer:**

- Purpose: Orchestrating command lifecycle, permission evaluation, module state management, and RPC synchronization.
- Location: `src/core/dispatch.ts`, `src/core/ModuleManager.ts`, `src/core/rpcRouter.ts`
- Contains: Dispatch pipeline, rate limiters, synthetic interaction adapters, guild sync logic.
- Depends on: `packages/module-runtime`, `packages/permits`, `packages/cache`
- Used by: Gateway listeners, Discord interactions, Dashboard RPC requests.

**Domain Module Layer:**

- Purpose: Encapsulates specific feature logic (Moderation, Economy, Leveling, Tickets, TempVC, Roles, Logging, Security).
- Location: `modules/<category>/<module>/`
- Contains: `manifest.json`, entry files, event listeners, business services.
- Depends on: `@lumi/module-kit`, `@lumi/ui`
- Used by: Application dispatch layer.

**Infrastructure & Persistence Layer:**

- Purpose: Database persistence, Redis caching, pub/sub messaging, audio streaming, external git downloader.
- Location: `packages/db`, `packages/cache`, `packages/redis`, `packages/downloader`, `packages/scheduler`
- Contains: Prisma models, cache codecs, Redlock mechanisms, scheduler workers.
- Depends on: External databases (PostgreSQL, Redis) and external services.
- Used by: Bot core composition root and injected into modules.

## Data Flow

### Primary Request Path (Discord Slash Command)

1. User invokes slash command in Discord client.
2. Discord Gateway emits `interactionCreate` event (`src/core/gateway.ts`).
3. Event intercepted by `CommandDispatcher` (`src/core/dispatch.ts`).
4. Permission and permit pre-flight check evaluated via `@lumi/permits` (`src/core/commandGuards.ts`).
5. Cooldowns and concurrency locks claimed via `services.cache` and Redis token bucket.
6. Target module command handler executed (`modules/<cat>/<mod>/...`).
7. Handler reads/mutates state via `services.data` (`ScopedDataStore`).
8. Response constructed using `@lumi/ui` Components V2 card builders (`makeSuccessCard`, `makeCard`).
9. Response replied to Discord interaction.

### Secondary Flow Name (Dashboard Module State Toggle)

1. User toggles module state in SvelteKit web dashboard (`apps/dashboard/src/routes/guilds/[guildId]/modules/+page.server.ts`).
2. SvelteKit server action sends HTTP `POST /api/v1/guilds/:id/modules/:module/state` to bot RPC (`src/core/rpc/guilds.ts`).
3. RPC router validates `RPC_INTERNAL_TOKEN` Bearer auth.
4. Bot updates `GuildModule` record in PostgreSQL (`GuildModule.enabled = boolean`).
5. Bot updates in-memory `ModuleManager` state for guild and re-registers/unregisters guild slash commands (`src/core/commandSync.ts`).
6. Cache invalidation event published to Redis `lumi:invalidation` pub/sub channel.
7. Bot returns updated module state JSON to dashboard.

**State Management:**

- Short-lived state: In-memory L1 LRU cache (capped at 5s TTL) with Redis L2 fallback.
- Durable configuration: PostgreSQL database managed via Prisma ORM.
- Module-specific data: Isolated using `ScopedDataStore` keyed by `(guildId, moduleName, targetId, key)` in `module_data` table.

## Key Abstractions

**`defineModule`:**

- Purpose: Standard factory for first-party and third-party modules defining metadata, permissions, commands, listeners, tasks, and admin UI.
- Examples: `modules/moderation/mod/src/index.ts`, `modules/utility/afk/src/index.ts`
- Pattern: Declarative Module Definition with lifecycle hooks (`onLoad`, `onUnload`).

**`ScopedDataStore` & `ScopedDataAccessor`:**

- Purpose: Safe, multi-tenant state persistence partitioning data across `guild`, `user`, `member`, `channel`, `role`, and `global` scopes.
- Examples: `packages/module-kit/src/data.ts`, `packages/db/src/helpers/moduleData.ts`
- Pattern: Scoped Repository / Unit of Work.

**`NamespacedCache`:**

- Purpose: Multi-tier caching abstraction with single-flight request coalescing, negative caching, and pub/sub cache coherence.
- Examples: `packages/cache/src/cache.ts`
- Pattern: Cache-Aside with Single-Flight Promise Coalescing.

**`Components V2 Card System`:**

- Purpose: Unified user-facing message presentation ensuring brand consistency across all bot output without legacy embeds.
- Examples: `packages/ui/src/cards.ts`
- Pattern: Fluent Builder / Factory Method.

## Entry Points

**Bot Core Application:**

- Location: `src/index.ts`
- Triggers: Process startup (`bun src/index.ts` or Docker container boot)
- Responsibilities: Wires DI container, connects PostgreSQL and Redis, initializes module host, starts RPC server and metrics exporter, logs into Discord Gateway.

**Multi-Process Sharding Cluster:**

- Location: `src/cluster.ts`
- Triggers: Fleet execution (`bun src/cluster.ts`)
- Responsibilities: Orchestrates multi-process Discord sharding manager.

**Web Dashboard Application:**

- Location: `apps/dashboard/src/hooks.server.ts`
- Triggers: HTTP requests to web dashboard server (`bun apps/dashboard/build/index.js` or Vite dev)
- Responsibilities: Handles OAuth2 authentication, session validation, route authorization, and proxying RPC calls to bot core.

## Architectural Constraints

- **Single-Threaded Event Loop:** JavaScript/Bun event loop model. CPU-intensive operations (image generation via Canvas, cryptographic hashing) must be non-blocking or yielded.
- **Global State Prohibition:** No shared mutable module-level global singletons. All state must be stored in Redis or PostgreSQL via `services.data` or `services.cache`.
- **Restricted Module Imports:** Modules are forbidden from importing `@prisma/client`, `@lumi/db`, `@lumi/cache`, `@lumi/redis`, `ioredis`, `@lumi/module-runtime`, or `@lumi/downloader`. Enforced by Biome linter.
- **Strict Components V2 Rule:** Direct usage of Discord `EmbedBuilder` or `embeds:` field in interaction replies is strictly banned; all messages use `@lumi/ui` cards.

## Anti-Patterns

### Direct Database Access from Modules

**What happens:** Module files attempting to import `@prisma/client` or `@lumi/db`.
**Why it's wrong:** Breaks module isolation, bypasses scoped multi-tenancy guarantees, and violates third-party addon security rules.
**Do this instead:** Use `services.data` (`ScopedDataStore`) or domain-specific helpers provided via `services.helpers` (`packages/module-kit/src/types.ts`).

### Uncoordinated In-Memory State

**What happens:** Storing guild settings or user state in process-local JavaScript `Map` or `Set`.
**Why it's wrong:** Causes desynchronization across multi-process cluster workers or restarts; prevents cache invalidation bus from maintaining consistency.
**Do this instead:** Use `services.cache` or `services.data` with proper TTL and Redis pub/sub invalidation.

### Legacy Discord Embeds

**What happens:** Creating responses with `new EmbedBuilder()` or passing `embeds: [...]`.
**Why it's wrong:** Violates Lumi v2 design system and breaks consistency across mobile and desktop clients.
**Do this instead:** Use `makeCard`, `makeInfoCard`, `makeSuccessCard`, `makeErrorCard` from `@lumi/ui` with `MessageFlags.IsComponentsV2`.

## Error Handling

**Strategy:** Fail-fast at boundaries, friendly user-facing cards for expected domain errors, structured contextual logging for unexpected exceptions.

**Patterns:**

- Expected user-facing errors: Thrown as standard `Error` and formatted using `makeErrorCard(err.message)` or `commandErrorCard(err)`.
- Discord REST errors: Normalized via `src/core/errors.ts` into clear human-readable messages.
- Unexpected errors: Caught by outer dispatch handler, logged with full error object and metadata, and rendered as generic internal error cards to users.

## Cross-Cutting Concerns

**Logging:** Structured JSON logging via Pino (`@lumi/foundation`), contextualized with module name, guild ID, and error stack.
**Validation:** Zod schemas for all module manifests, configuration inputs, and RPC request payloads.
**Authentication & Authorization:** Two-tier check: Discord gateway permission bitfields combined with `@lumi/permits` granular node tree.

---

_Architecture analysis: 2026-11-30_
