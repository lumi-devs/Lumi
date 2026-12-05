---
last_mapped_commit: 4d34c808ec87eb592f64d289fabefa15995b0c56
last_mapped_at: 2026-11-30
---

# Codebase Structure

**Analysis Date:** 2026-11-30

## Directory Layout

```
lumi-v2/
├── .planning/               # GSD planning artifacts and codebase mapping documents
│   └── codebase/            # Evidence-backed codebase maps (STACK, ARCHITECTURE, etc.)
├── agents/                  # Architecture specs, domain references, audits, and research
│   ├── architecture/        # Canonical technical specifications (cache, db, rpc, etc.)
│   ├── audits/              # Architectural audits and reconnaissance reports
│   ├── conventions/         # Engineering guidelines and testing conventions
│   ├── domains/             # Deep domain guides (tickets, audio, stats, etc.)
│   └── research/            # Comparative analysis and reference bot audits
├── apps/                    # Monorepo full-stack web applications
│   └── dashboard/           # SvelteKit SSR administrative web dashboard
├── docs/                    # Public operator and module-author documentation
│   ├── architecture/        # High-level architecture overviews
│   ├── developers/          # Module and addon authoring guides, security policies
│   └── operations/          # Deployment and infrastructure documentation
├── modules/                 # Bundled first-party toggleable feature modules
│   ├── community/           # leveling, economy, stats, tickets, audio, quote
│   ├── logging/             # audit and message logs
│   ├── moderation/          # moderation cases, bans, timeouts, warnings
│   ├── role-menus/          # button and select menu role assignment
│   ├── roles/               # autorole, bulkrole, voiceroles
│   ├── security/            # antinuke, automod, backups, join-gate, verification, panic
│   └── utility/             # afk, info, nick, reminders, tempvc
├── packages/                # Reusable workspace libraries
│   ├── audio/               # Shoukaku client wrapper and audio manager
│   ├── cache/               # Two-tier L1 LRU + L2 Redis cache with single-flight
│   ├── clustering/          # Multi-process sharding manager integration
│   ├── cron/                # Standalone 5-field cron parser and scheduler engine
│   ├── db/                  # Prisma client, PostgreSQL schema, DbHelpers
│   ├── downloader/          # Addon git downloader, validator, and manager
│   ├── foundation/          # Shared Pino structured logger and base utilities
│   ├── module-kit/          # Module SDK, lifecycle contracts, testing utilities
│   ├── module-runtime/      # Module manifest discovery, validation, DAG loader
│   ├── observability/       # Prometheus metrics server and health probes
│   ├── permits/             # Dynamic RBAC node tree evaluator and repository
│   ├── redis/               # Redis connection manager, invalidation bus, Redlock
│   ├── scheduler/           # Distributed recurring task scheduler with Redis locks
│   └── ui/                  # Components V2 card builders and design palette
├── scripts/                 # Development, migration, addon tooling, and setup scripts
├── src/                     # Deployable bot process root
│   ├── admin/               # In-Discord control panel router and commands (/lumi)
│   ├── core/                # Bot lifecycle, gateway event dispatcher, RPC server
│   ├── cluster.ts           # Multi-process sharding cluster entry point
│   └── index.ts             # Primary bot application entry point
└── tests/                   # Monorepo cross-cutting and integration test suites
    ├── load/                # Performance and load testing scripts
    └── unit/                # Unit tests covering core subsystems and dispatch
```

## Directory Purposes

**`src/`:**

- Purpose: Composition root and core lifecycle of the Lumi bot process.
- Contains: Application startup (`index.ts`), gateway listeners (`core/gateway.ts`), interaction dispatcher (`core/dispatch.ts`), internal RPC HTTP server (`core/rpcRouter.ts`), and `/lumi` admin panel (`admin/`).
- Key files: `src/index.ts`, `src/core/dispatch.ts`, `src/core/gateway.ts`, `src/core/rpcRouter.ts`

**`modules/`:**

- Purpose: All first-party feature modules organized into domain categories (`community`, `security`, `utility`, `moderation`, `roles`, `logging`, `role-menus`).
- Contains: Self-contained module folders each containing `manifest.json`, TypeScript source code, tests, and optional interactive admin panels (`admin.ts`).
- Key files: `modules/moderation/mod/src/index.ts`, `modules/utility/afk/src/index.ts`, `modules/community/tickets/src/index.ts`

**`packages/`:**

- Purpose: Isolated, modular workspace libraries consumed by bot core and feature modules.
- Contains: Foundational infrastructure libraries with strict boundaries and zero circular dependencies.
- Key files: `packages/cache/src/cache.ts`, `packages/db/prisma/schema.prisma`, `packages/module-kit/src/index.ts`, `packages/permits/src/evaluator.ts`, `packages/ui/src/cards.ts`

**`apps/dashboard/`:**

- Purpose: SvelteKit SSR administrative web dashboard providing graphical server management.
- Contains: Web routes (`src/routes/`), server endpoints, OAuth2 session manager (`src/lib/server/session.ts`), and RPC client (`src/lib/server/rpc.ts`).
- Key files: `apps/dashboard/src/hooks.server.ts`, `apps/dashboard/src/lib/server/rpc.ts`, `apps/dashboard/src/routes/guilds/[guildId]/+layout.server.ts`

**`agents/`:**

- Purpose: Repository architectural cartography, domain guides, and technical audit findings.
- Contains: Reference documentation for human developers and AI pair programmers.
- Key files: `agents/00-index.md`, `agents/architecture/architecture.md`, `agents/conventions/conventions.md`

## Key File Locations

**Entry Points:**

- `src/index.ts`: Main Discord bot entry point and dependency wiring.
- `src/cluster.ts`: Multi-process sharding manager entry point.
- `apps/dashboard/src/hooks.server.ts`: SvelteKit server lifecycle and auth hook.

**Configuration:**

- `package.json`: Root monorepo scripts, dependencies, and workspace definitions.
- `tsconfig.json`: Root TypeScript compiler options and workspace path mappings.
- `biome.json`: Biome linter configuration and import restrictions.
- `packages/db/prisma/schema.prisma`: Canonical PostgreSQL database schema.
- `.env.example`: Template for bot environment variables.
- `apps/dashboard/.env.example`: Template for dashboard web environment variables.

**Core Logic:**

- `src/core/dispatch.ts`: Interaction and command execution pipeline.
- `src/core/rpcRouter.ts`: Internal HTTP RPC endpoints for web dashboard.
- `packages/module-runtime/src/loader.ts`: Topological DAG module loader.
- `packages/permits/src/evaluator.ts`: RBAC permit permission evaluator.
- `packages/cache/src/cache.ts`: Two-tier cache with invalidation pub/sub.

**Testing:**

- `vitest.config.ts`: Vitest test configuration and path resolution aliases.
- `packages/module-kit/src/testing.ts`: In-memory mock services for module unit testing.
- `tests/unit/`: Monorepo-level unit tests for dispatch, permissions, and cache.

## Naming Conventions

**Files:**

- TypeScript Source: `camelCase.ts` (e.g., `dispatch.ts`, `commandGuards.ts`, `rpcRouter.ts`)
- TypeScript Classes/Panels: `PascalCase.ts` (e.g., `HubPanel.ts`, `PermitPanel.ts`, `ModuleManager.ts`)
- Test Files: `kebab-case.test.ts` (e.g., `command-sync.test.ts`, `scoped-data.test.ts`, `evaluator.test.ts`)
- Manifests: `manifest.json` (strictly lowercase with `.json` extension)
- Documentation: `kebab-case.md` or `UPPERCASE.md` (e.g., `README.md`, `architecture.md`, `conventions.md`)

**Directories:**

- Packages: `packages/kebab-case/` (e.g., `packages/module-kit/`, `packages/module-runtime/`)
- Modules: `modules/<category>/<module-name>/` (e.g., `modules/community/leveling/`, `modules/security/automod/`)
- Dashboard Routes: SvelteKit conventions `apps/dashboard/src/routes/guilds/[guildId]/`

## Where to Add New Code

**New First-Party Feature Module:**

- Directory: `modules/<category>/<feature-name>/`
- Required files:
  - `manifest.json`: Module metadata, category, permissions, required dependencies.
  - `src/index.ts`: Primary module export created via `defineModule(...)`.
  - `src/commands/*.ts`: Command definitions created via `defineCommand(...)`.
  - `admin.ts`: Interactive admin panel and settings components.
  - `tests/*.test.ts`: Unit tests using `@lumi/module-kit/testing`.

**New Shared Library / Package:**

- Directory: `packages/<package-name>/`
- Requirements: Add to `packages/*` workspace, declare in root `tsconfig.json` paths and `vitest.config.ts` aliases. Export public APIs from `src/index.ts`.

**New Built-in Admin Feature / Slash Command:**

- Directory: `src/admin/commands/` or `src/admin/panel/`
- Pattern: Register in `src/admin/panel/registry.ts` or add top-level built-in commands with `module: null`.

**New Dashboard View / Page:**

- Directory: `apps/dashboard/src/routes/guilds/[guildId]/<feature>/`
- Pattern: Create `+page.svelte` and `+page.server.ts`; call bot RPC via `src/lib/server/rpc.ts` for live state.

## Special Directories

**`data/addons/`:**

- Purpose: Destination directory where external third-party addons are cloned and installed.
- Generated: Managed dynamically by `packages/downloader/src/manager.ts`.
- Committed: No (ignored via `.gitignore`).

**`data/repos/`:**

- Purpose: Git bare repository cache used by the downloader to manage addon checkouts.
- Generated: Created by addon git sync.
- Committed: No (ignored via `.gitignore`).

**`node_modules/`:**

- Purpose: Workspace installed npm dependencies managed by Bun.
- Generated: Yes (`bun install`).
- Committed: No.

---

_Structure analysis: 2026-11-30_
