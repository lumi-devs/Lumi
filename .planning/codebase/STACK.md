---
last_mapped_commit: 4d34c808ec87eb592f64d289fabefa15995b0c56
last_mapped_at: 2026-11-30
---

# Technology Stack

**Analysis Date:** 2026-11-30

## Languages

**Primary:**

- TypeScript 6.0.3 (`ES2022` target, `ESNext` modules) - Bot core (`src/`), shared libraries (`packages/*`), feature modules (`modules/*`), and web dashboard (`apps/dashboard/`)

**Secondary:**

- SQL (PostgreSQL dialect) - Database migrations (`packages/db/prisma/migrations/`)
- Nix - Hermetic development environment (`flake.nix`, `.envrc`)
- Shell (Bash) - Operational tooling and backup/restore scripts (`scripts/*.sh`)

## Runtime

**Environment:**

- Bun >=1.4.4 (primary JavaScript runtime and package manager; uses Bun's fast native SQLite/file APIs, test runner compatibility, and ESM loader)
- Node.js compatibility target (v24.x LTS runtime compatibility in containerized dashboard via `@sveltejs/adapter-node`)

**Package Manager:**

- Bun 1.4.4 (`bun.lock` present)
- Monorepo workspace configuration via Bun workspaces (`package.json` with `packages/*` and `apps/*`)

## Frameworks

**Core:**

- Discord.js 14.28.1 - Discord Gateway client and REST API interaction (`src/core/gateway.ts`, `packages/module-kit/src/`)
- SvelteKit 3.4.0 & Svelte 5.59.1 - Full-stack SSR administrative web dashboard (`apps/dashboard/`)
- Prisma 7.10.1 (`@prisma/client`, `@prisma/adapter-pg`) - Relational ORM and PostgreSQL schema management (`packages/db/`)
- ioredis 6.1.0 - High-performance Redis client for caching, invalidation pub/sub, distributed locks, and rate limiting (`packages/redis/`)
- Shoukaku 4.3.0 & @discordjs/voice 0.19.2 - Audio subsystem and Lavalink/NodeLink client connectivity (`packages/audio/`, `modules/community/audio/`)

**Testing:**

- Vitest 5.1.2 - Monorepo test runner across packages, modules, and core (`vitest.config.ts`)
- @vitest/coverage-v8 5.1.2 - V8 code coverage provider (`vitest.config.ts`)

**Build/Dev:**

- TypeScript 6.0.3 (`tsc`) - Type checking (`tsconfig.json`)
- Biome 2.6.9 (`@biomejs/biome`) - Fast code linter with custom restricted imports rules (`biome.json`)
- Prettier 3.10.1 (`prettier-plugin-svelte`) - Code formatter (`package.json`)
- Vite 8.3.8 - Dashboard bundling and development server (`apps/dashboard/vite.config.ts`)

## Key Dependencies

**Critical:**

- `discord.js` (^14.28.1) - Primary interface to Discord API, Gateway, and Components V2 (`packages/ui/`, `packages/module-kit/`)
- `@prisma/client` (^7.10.1) & `pg` (^8.23.1) - Persistence layer for PostgreSQL (`packages/db/`)
- `ioredis` (^6.1.0) - Distributed caching, Redlock, and pub/sub bus (`packages/redis/`)
- `devalue` (^6.0.3) - High-fidelity serialization for cache objects supporting `Date`, `BigInt`, `RegExp`, `Map`, `Set`, and circular references (`packages/cache/`)
- `zod` (^4.6.7) - Schema validation for module manifests, runtime configurations, and API inputs (`packages/module-runtime/`, `packages/module-kit/`)
- `pino` (^10.4.0) - High-throughput structured JSON logging (`packages/foundation/`)
- `prom-client` (^15.1.3) - Prometheus metrics collection and HTTP export (`packages/observability/`)

**Infrastructure:**

- `isomorphic-git` (^1.44.19) - Git operations for downloading, validating, and updating external third-party addons (`packages/downloader/`)
- `canvas` (^3.2.3) - Server-side image rendering for leveling rank cards and quotes (`packages/ui/`, `modules/community/leveling/`, `modules/community/quote/`)
- `libsodium-wrappers` (^0.8.4) & `opusscript` (^0.1.1) - Discord voice audio packet encryption and encoding (`package.json`)
- `@distube/ytdl-core` (^5.2.1) - YouTube stream resolution fallback (`package.json`)

## Configuration

**Environment:**

- Centralized `.env` loading with templates in `.env.example` and `apps/dashboard/.env.example`
- Critical environment variables:
  - `BOT_TOKEN`: Discord Bot Token
  - `DATABASE_URL`: PostgreSQL connection string (`postgresql://...`)
  - `REDIS_URL`: Redis connection string (`redis://...`)
  - `RPC_INTERNAL_TOKEN`: Bearer token securing internal HTTP RPC communication between dashboard and bot core
  - `OWNER_IDS`: Comma-separated Discord User IDs granted administrative control
  - `METRICS_PORT`: Port for Prometheus metrics (default 9090)
  - `RPC_URL`: URL of the internal bot RPC server (default `http://127.0.0.1:8091`)

**Build:**

- Root `tsconfig.json`: Strict TypeScript configuration with workspace path mappings (`@lumi/core`, `@lumi/db`, `@lumi/cache`, etc.)
- `biome.json`: Linter enforcing `noExplicitAny` and restricted imports in `modules/**/*.ts` (preventing direct DB/Redis/Prisma imports)
- `vitest.config.ts`: Configures test execution across all workspace packages and modules

## Platform Requirements

**Development:**

- Linux (x86_64 or aarch64) with Nix (`flake.nix` provides Bun 1.4.4, Node.js 24.x, PostgreSQL 18.x, Redis 8.x)
- Docker / Docker Compose for containerized local services (`docker-compose.yml`)

**Production:**

- Linux container deployment via Docker (`Dockerfile`, `apps/dashboard/Dockerfile`)
- Managed PostgreSQL database (version 15+)
- Managed Redis instance (version 7+)
- Optional NodeLink / Lavalink server for audio capabilities

---

_Stack analysis: 2026-11-30_
