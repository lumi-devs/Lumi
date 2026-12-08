# Production Deployment & Operations

This guide covers running Lumi v2 in production with Docker Compose, Nix, or systemd, along with health probes, Prometheus observability, and backup/restore workflows.

---

## 1. Prerequisites

- **Discord Application**: Enable **Server Members**, **Message Content**, and **Presence** privileged gateway intents. Invite with `bot` and `applications.commands` scopes.
- **PostgreSQL 18+** and **Redis 8+** (single endpoint; no Cluster/Sentinel required).
- **Bun 1.4.4+** (when running outside Docker).

---

## 2. Docker Compose (Recommended)

1. Copy `.env.example` to `.env` and configure the required values:
   - `BOT_TOKEN`: Discord bot token
   - `OWNER_IDS`: Optional comma-separated Discord user IDs for additional bot owners (the Discord application owner(s) are auto-detected at startup). `bun run setup` requires a value, so set it there as well.
   - `POSTGRES_PASSWORD`, `REDIS_PASSWORD`
   - `RPC_INTERNAL_TOKEN`: Shared bearer secret between bot RPC (`:8091`) and dashboard
   - `WEB_BASE_URL`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET`: required because Compose interpolates the dashboard block before choosing services
2. Pin `LUMI_TAG` to a release tag in `.env` (avoid floating `latest` in production).
3. Start the stack:

```sh
docker compose pull
docker compose up -d
```

Compose starts `postgres` and `redis`, then the one-shot `migrate` service (`bun run
db:migrate:deploy`), then `bot` once migrations exit `0`, then `dashboard` once the bot is healthy.
There are no Compose profiles. `docker compose up -d` re-runs `migrate` after every pull.

4. Monitor startup:

```sh
docker compose logs -f bot
docker compose logs migrate
```

> **Note:** The `lumi-bot` image bundles `src/index.ts`, keeps `canvas` (native bindings) and Prisma CLI runtime dependencies for `migrate`, and prunes non-runtime frontend/dev packages (`typescript`, `jsdom`, `elkjs`, `react`, `*.d.ts`, `*.map`, `*.md`).

---

## 3. Health, Readiness & Metrics (`:9090`)

`packages/observability` exposes three HTTP endpoints on `METRICS_PORT` (default `9090`):

| Endpoint       | Purpose                         | Success (`200`)                                                                                          | Failure (`503`)                    |
| :------------- | :------------------------------ | :------------------------------------------------------------------------------------------------------- | :--------------------------------- |
| `GET /healthz` | Process liveness probe          | `{ "ok": true, "draining": ... }`                                                                        | Process unhealthy                  |
| `GET /readyz`  | Traffic/gateway readiness probe | `{ "ok": true }` (Discord ready & not draining)                                                          | `{ "ok": false, "draining": ... }` |
| `GET /metrics` | Prometheus text metrics         | `prom-client` metrics (`lumi_cache_*`, `lumi_commands_executed_total`, `lumi_http_requests_total`, etc.) | n/a                                |

Configure container/orchestrator liveness probes against `/healthz` and readiness probes against `/readyz`. During `SIGINT`/`SIGTERM`, Lumi flips `draining = true` immediately so `/readyz` returns `503` while in-flight scheduler jobs and module unloads complete.

---

## 4. Sharding & Replicas

There is no separate orchestrator process. Scale by running more bot replicas, each with an explicit shard slice:

| Variable | Meaning |
| :--- | :--- |
| `TOTAL_SHARDS` | Shard count reported to Discord (`SHARD_COUNT` is accepted as an alias). |
| `SHARDS` | Comma/range list this replica owns, e.g. `0-4,10-14`. |
| `CLUSTER_ID` | Replica index; scopes scheduler job names, distributed locks, RPC/metrics ports, and the cluster heartbeat row. |

Without `SHARDS`, a replica derives its slice from `CLUSTER_ID` × `SHARDS_PER_CLUSTER`. Every replica runs every due scheduled task, so tasks iterate only the guilds their own shards can see. `CLUSTER_ID` must be unique per replica, otherwise replicas share scheduler locks and only one of them advances its slice.

---

## 5. Dashboard Deployment (`apps/dashboard`)

The SvelteKit dashboard runs as a separate service connected to the same PostgreSQL, Redis, and bot RPC endpoint:

- Configure `apps/dashboard/.env` by copying `apps/dashboard/.env.example`. The code reads
  `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_OAUTH_REDIRECT_URI`, `DATABASE_URL`,
  `REDIS_URL`, `SESSION_SECRET`, `RPC_URL`, and `RPC_INTERNAL_TOKEN`. Set `ORIGIN` (or
  `PROTOCOL_HEADER` plus `HOST_HEADER`) when running `build/index.js` behind a proxy in production.
- Keep the dashboard and bot on the **exact same release tag**.
- The dashboard enforces strict CSP (`script-src 'self'`), `httpOnly`/`sameSite: lax` HMAC sessions, `_csrf` form tokens, and `Origin`/`Sec-Fetch-Site` validation on all mutating HTTP requests.

---

## 6. Verification & Build Commands

Inside `nix develop` (or with Bun 1.4.4+ installed):

```sh
bun run typecheck           # Workspace TypeScript check
bun run dashboard:typecheck # SvelteKit sync + svelte-check + tsc
bun run lint                # Biome lint across all files
bun run test                # Vitest unit & load suite
bun run build               # Production bot bundle (dist/)
bun run dashboard:build     # Production SvelteKit build
```
