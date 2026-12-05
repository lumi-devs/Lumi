# Production Deployment & Operations

This guide covers running Lumi v2 in production with Docker Compose, Nix, or systemd, along with health probes, Prometheus observability, and backup/restore workflows.

---

## 1. Prerequisites

- **Discord Application**: Enable **Server Members**, **Message Content**, and **Presence** privileged gateway intents. Invite with `bot` and `applications.commands` scopes.
- **PostgreSQL 18+** and **Redis 8+** (single endpoint; no Cluster/Sentinel required).
- **Bun 1.4.4+** (when running outside Docker).

---

## 2. Docker Compose (Recommended)

1. Copy `.env.example` to `.env` and configure required secrets:
   - `BOT_TOKEN` — Discord bot token
   - `OWNER_IDS` — Optional comma-separated Discord user IDs for additional bot owners (the Discord application owner(s) are auto-detected at startup)
   - `POSTGRES_PASSWORD`, `REDIS_PASSWORD`
   - `RPC_INTERNAL_TOKEN` — Shared bearer secret between bot RPC (`:8091`) and dashboard
2. Pin `LUMI_TAG` to a release tag in `.env` (avoid floating `latest` in production).
3. Run database migrations before starting or upgrading containers:

```sh
docker compose pull
docker compose --profile migrate run --rm migrate
docker compose up -d
```

4. Monitor startup:

```sh
docker logs -f lumi-bot
```

> **Note:** The bot process never runs `prisma migrate` automatically. Always run the `migrate` profile after pulling a new image. The `lumi-bot` image bundles `src/index.ts`, keeps `canvas` (native bindings) and Prisma CLI runtime dependencies for `migrate`, and prunes non-runtime frontend/dev packages (`typescript`, `jsdom`, `elkjs`, `react`, `*.d.ts`, `*.map`, `*.md`).

---

## 3. Health, Readiness & Metrics (`:9090`)

`packages/observability` exposes three HTTP endpoints on `METRICS_PORT` (default `9090`):

| Endpoint       | Purpose                         | Success (`200`)                                                                                          | Failure (`503`)                    |
| :------------- | :------------------------------ | :------------------------------------------------------------------------------------------------------- | :--------------------------------- |
| `GET /healthz` | Process liveness probe          | `{ "ok": true, "draining": ... }`                                                                        | Process unhealthy                  |
| `GET /readyz`  | Traffic/gateway readiness probe | `{ "ok": true }` (Discord ready & not draining)                                                          | `{ "ok": false, "draining": ... }` |
| `GET /metrics` | Prometheus text metrics         | `prom-client` metrics (`lumi_cache_*`, `lumi_commands_executed_total`, `lumi_http_requests_total`, etc.) | —                                  |

Configure container/orchestrator liveness probes against `/healthz` and readiness probes against `/readyz`. During `SIGINT`/`SIGTERM`, Lumi flips `draining = true` immediately so `/readyz` returns `503` while in-flight scheduler jobs and module unloads complete.

---

## 4. Dashboard Deployment (`apps/dashboard`)

The SvelteKit dashboard runs as a separate service connected to the same PostgreSQL, Redis, and bot RPC endpoint:

- Configure `apps/dashboard/.env` with Discord OAuth2 credentials (`DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`), `DATABASE_URL`, `REDIS_URL`, `SESSION_SECRET`, `BOT_RPC_URL`, and `RPC_INTERNAL_TOKEN`.
- Keep the dashboard and bot on the **exact same release tag**.
- The dashboard enforces strict CSP (`script-src 'self'`), `httpOnly`/`sameSite: lax` HMAC sessions, `_csrf` form tokens, and `Origin`/`Sec-Fetch-Site` validation on all mutating HTTP requests.

---

## 5. Verification & Build Commands

Inside `nix develop` (or with Bun 1.4.4+ installed):

```sh
bun run typecheck           # Workspace TypeScript check
bun run dashboard:typecheck # SvelteKit sync + svelte-check + tsc
bun run lint                # Biome lint across all files
bun run test                # Vitest unit & load suite
bun run build               # Production bot bundle (dist/)
bun run dashboard:build     # Production SvelteKit build
```
