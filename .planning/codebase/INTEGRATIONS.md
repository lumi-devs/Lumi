---
last_mapped_commit: 4d34c808ec87eb592f64d289fabefa15995b0c56
last_mapped_at: 2026-11-30
---

# External Integrations

**Analysis Date:** 2026-11-30

## APIs & External Services

**Discord API & Gateway:**

- Service: Discord Gateway (v10 WebSocket) and Discord REST API
  - SDK/Client: `discord.js` (^14.28.1)
  - Auth: `BOT_TOKEN`
  - Purpose: Bot gateway connection, receiving gateway events (guilds, messages, members, voice state), dispatching application slash commands, interactions, and components.
  - Used in: `src/core/gateway.ts`, `src/core/dispatch.ts`, `packages/module-kit/src/`

**Discord OAuth2:**

- Service: Discord OAuth2 Identity Provider
  - SDK/Client: Direct fetch / SvelteKit server endpoints
  - Auth: `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_OAUTH_REDIRECT_URI`
  - Purpose: Authenticating server managers and members logging into the web dashboard (`apps/dashboard/src/routes/auth/`).

**Audio Stream Servers (NodeLink / Lavalink):**

- Service: NodeLink v2 / Lavalink v4
  - SDK/Client: `shoukaku` (^4.3.0) via `@lumi/audio`
  - Auth: `LAVALINK_PASSWORD` (`LAVALINK_HOST`, `LAVALINK_PORT`, `LAVALINK_SECURE`)
  - Purpose: High-performance audio streaming, decoding, DSP audio filtering, and voice channel playback.
  - Used in: `packages/audio/src/`, `modules/community/audio/`

**Git Repositories (Addons Downloader):**

- Service: Remote Git hosts (GitHub, GitLab, self-hosted)
  - SDK/Client: `isomorphic-git` and system `git` CLI
  - Auth: `GIT_TOKEN`, `GIT_USERNAME`
  - Purpose: Fetching, pinning, validating, and updating external third-party addons into `data/addons/`.
  - Used in: `packages/downloader/src/`

## Data Storage

**Databases:**

- PostgreSQL (v15+)
  - Connection: `DATABASE_URL` (`postgresql://user:pass@host:port/dbname`)
  - Client: Prisma ORM (`@prisma/client` ^7.10.1 with `@prisma/adapter-pg` driver)
  - Purpose: Persistent source of truth for guilds, permits, module enablement, leveling stats, economy balances, tickets, moderation cases, and audit logs.
  - Location: `packages/db/`

**File Storage:**

- Local filesystem only (`data/addons/`, `data/repos/`)
  - Backups and module assets stored locally on disk or as JSON serialized state in the database (`SecurityBackup` table).

**Caching & Key-Value:**

- Redis (v7+)
  - Connection: `REDIS_URL` (`redis://host:port/db`) or `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`
  - Client: `ioredis` (^6.1.0) via `@lumi/redis`
  - Purpose: Distributed L2 cache, pub/sub invalidation bus (`lumi:invalidation`), distributed locks (Redlock), and rolling rate-limit counters.
  - Location: `packages/redis/`, `packages/cache/`

## Authentication & Identity

**Dashboard Web Sessions:**

- Auth Approach: Signed HMAC session cookies stored in Redis
  - Secret: `SESSION_SECRET`
  - Expiration: `SESSION_TTL_SECONDS` (idle timeout, default 7 days), `SESSION_MAX_AGE_SECONDS` (absolute lifetime, default 30 days)
  - Implementation: `apps/dashboard/src/lib/server/session.ts`

**Internal Bot RPC Auth:**

- Auth Approach: Bearer token validation
  - Secret: `RPC_INTERNAL_TOKEN`
  - Enforcement: Mandatory on all non-loopback connections to the bot RPC HTTP control server (`src/core/rpcRouter.ts`, `apps/dashboard/src/lib/server/rpc.ts`).

**Role-Based Access Control (Permits):**

- Auth Approach: Granular node-based permit tree (`@lumi/permits`)
  - Evaluates grant/deny polarity, user/role/channel assignments, time schedules, and wildcards (`*`, `mod.*`).
  - Implementation: `packages/permits/src/evaluator.ts`

## Monitoring & Observability

**Error Tracking:**

- Structured JSON logging to stdout via Pino (`@lumi/foundation`)
- In-memory ring buffer error store for admin introspection (`src/core/errorStore.ts`)

**Metrics & Telemetry:**

- Prometheus metrics exporter using `prom-client`
  - Port: `METRICS_PORT` (default 9090)
  - Endpoints:
    - `GET /metrics` - Prometheus formatted metrics (command executions, latency, cache hits/misses, gateway ping)
    - `GET /healthz` - Liveness probe (Redis and DB connectivity checks)
  - Implementation: `packages/observability/src/`

## CI/CD & Deployment

**Hosting:**

- Containerized Linux environment using Docker / Podman
  - `Dockerfile`: Multi-stage build for Lumi Bot Core
  - `apps/dashboard/Dockerfile`: Standalone build for SvelteKit dashboard using Node.js/Alpine

**Process Orchestration:**

- Docker Compose (`docker-compose.yml`) coordinating:
  - `lumi-bot`
  - `lumi-dashboard`
  - `postgres` (PostgreSQL 16)
  - `redis` (Redis 7)

## Environment Configuration

**Required env vars:**

- `BOT_TOKEN`: Discord Bot API token
- `DATABASE_URL`: PostgreSQL connection URI
- `REDIS_URL`: Redis connection URI
- `RPC_INTERNAL_TOKEN`: Shared secret for dashboard-to-bot RPC
- `OWNER_IDS`: Discord user IDs with super-admin permissions

**Secrets location:**

- Stored exclusively in `.env` files or injected via container runtime environment variables. Never checked into git.

## Webhooks & Callbacks

**Incoming:**

- `GET /auth/callback`: OAuth2 code exchange from Discord (`apps/dashboard/src/routes/auth/callback/+server.ts`)
- `GET /api/v1/*`: Bot HTTP RPC endpoints for dashboard requests (`src/core/rpcRouter.ts`)
- `GET /healthz`: Health check probes for orchestrators
- `GET /verify/[token]`: Member verification web flow

**Outgoing:**

- Discord REST API calls for sending messages, updating guild settings, modifying roles, and channel operations.
- Discord Gateway WebSocket connection for state synchronization and event delivery.

---

_Integration audit: 2026-11-30_
