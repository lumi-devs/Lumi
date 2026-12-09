---
description: "Deploy Lumi with Docker Compose or Bun: required environment variables, image tags, health checks, metrics, sharding, and release publishing."
---

# Deployment

Production Lumi runs on Docker Compose or from source, and both paths share the same environment
variables. For a first local install, see [Setup](../../SETUP.md), which covers the Discord application
and dashboard login.

## Deployment prerequisites

- A Discord application with a bot user and the **Server Members** and **Message Content** intents
  enabled. The bot requests Guilds, Guild Members, Guild Messages, Message Reactions, Voice States,
  Message Content, Moderation, Invites, Webhooks, and Scheduled Events.
- **Presence** is optional. The bot drops the Presence intent and uses smaller caches when
  `LEAN_MEMORY` is true, which is the default. Set `LEAN_MEMORY=false` if you need presence data, and
  enable the Presence intent in the developer portal.
- A Discord OAuth2 client ID and secret for the dashboard, with the redirect URI registered in the
  Discord developer portal. The default is `${WEB_BASE_URL}/auth/callback`.
- PostgreSQL 18 and Redis 8, matching the images Compose uses. A single Redis endpoint is enough.
- Docker with Compose v2, or Bun 1.4.4 or newer for a source install.
- A host that can reach `discord.com` and the audio node, with free ports `4173` (dashboard), `8091`
  (bot RPC), and `9090` (metrics).

## Docker Compose

Copy `.env.example` to `.env`. Compose interpolates every required variable in the file before it
starts any service, so all of these must be set even when you only start the bot:

- `BOT_TOKEN`
- `POSTGRES_PASSWORD`, `REDIS_PASSWORD`
- `RPC_INTERNAL_TOKEN`, the shared secret the dashboard uses to call the bot
- `WEB_BASE_URL`
- `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`
- `SESSION_SECRET`

`OWNER_IDS` is optional. The [environment reference](../../SETUP.md#environment-reference) lists the
runtime knobs, audio settings, and session options.

Pin `LUMI_TAG` to a release instead of `latest`, so a restart cannot change the version under you.
`latest` is the newest stable release; a version such as `2.1.0`, a branch build such as `v2-develop`,
a CI build such as `build-1234`, or a commit SHA also works. The bot and dashboard images use the same
tag.

```sh
docker compose pull
docker compose up -d
docker compose logs -f bot
```

Startup order is handled for you: PostgreSQL and Redis first, then the one-shot `migrate` service, then
the bot once migrations exit cleanly, then the dashboard. The bot image contains the compiled bot and
keeps the Prisma CLI and native `canvas` bindings for migrations and image rendering.

## Updating the deployment

Set `LUMI_TAG` in `.env`, then pull and recreate:

```sh
docker compose pull
docker compose up -d
docker compose logs migrate
```

Migrations run before the bot restarts. Keep the dashboard on the same tag as the bot. To run
migrations without restarting anything:

```sh
docker compose run --rm migrate
```

Each push to `v2/develop` publishes `v2-develop`, `build-<run>`, and `sha-<commit>` image tags. A
specific build can be pinned even before it becomes a release.

## Health and metrics

The metrics server listens on `METRICS_PORT` (default `9090`) and exposes three endpoints.

| Endpoint       | Use it for | Healthy response                                           |
| :------------- | :--------- | :--------------------------------------------------------- |
| `GET /healthz` | Liveness   | `200` with `{"ok":true,"draining":false}`                  |
| `GET /readyz`  | Readiness  | `200` with `{"ok":true}`; `503` while starting or draining |
| `GET /metrics` | Prometheus | Text metrics such as `lumi_cache_hits_total`               |

The RPC server on `RPC_HTTP_PORT` (default `8091`) also answers `/healthz` and `/readyz`, and Compose
uses that port for the bot health check. Point your orchestrator's liveness probe at `/healthz` and its
readiness probe at `/readyz`. On `SIGINT` or `SIGTERM` the bot marks itself draining, stops the RPC
server, finishes running jobs and module cleanup, then exits within `SHUTDOWN_TIMEOUT_MS`.

The dashboard answers on `http://<host>:4173/healthz` with the status of its Redis and PostgreSQL
connections. Its bot API calls go to `RPC_URL`, which Compose sets to `http://bot:8091`.

## Replicas and sharding

The capacity model, exact layouts, identify budget, rolling deploy, and failover procedure live in
[the sharding runbook](../../agents/workflows/sharding.md). The process variables are:

| Variable              | Meaning                                                                                                                              |
| :-------------------- | :----------------------------------------------------------------------------------------------------------------------------------- |
| `TOTAL_SHARDS`        | Total shards reported to Discord. `SHARD_COUNT` is accepted too. Must be identical on every process.                                 |
| `SHARDS_PER_CLUSTER`  | Slice size used when `SHARDS` is unset. Default `25`.                                                                                |
| `SHARDS`              | Explicit slice for this replica, for example `25-49`. Wins over `SHARDS_PER_CLUSTER`.                                                |
| `CLUSTER_ID`          | Unique number for this replica. It scopes job names, locks, and the heartbeat row.                                                   |
| `CLUSTER_PORT_OFFSET` | Adds `CLUSTER_ID` to the RPC and metrics ports. Default `true`; the Compose scale profile sets `false` and assigns ports explicitly. |

Every slice must be disjoint, and the union must be exactly `0..TOTAL_SHARDS-1`. Entries outside that
range are ignored when `SHARDS` is parsed, so check the computed slice in the startup log. A slice that
resolves to no shards stops that process with an error instead of starting with no guilds.

## Sharding layouts and ports

For 100,000 guilds the scale profile runs four 25-shard clusters:

```sh
# .env
TOTAL_SHARDS=100
CLUSTER_1_SHARDS=0-24
CLUSTER_2_SHARDS=25-49
CLUSTER_3_SHARDS=50-74
CLUSTER_4_SHARDS=75-99

docker compose --profile scale up -d cluster-1 cluster-2 cluster-3 cluster-4
```

The profile is opt-in and does not change `docker compose up -d`, which still runs the single-node
`bot`. Do not run both: two processes would identify shard 0. Per-cluster metrics ports are `9091` to
`9094`; RPC ports are `8092` to `8095`.

Point every cluster at the same external audio nodes with `AUDIO_NODES` and leave
`AUTO_START_LOCAL_AUDIO_SERVER=false`. Four managed audio servers would compete for one port. Add-on
updates are safe across clusters because the downloader takes a global lock in Redis, and `/app/data`
is a shared volume.

## Scheduled work across replicas

Cron jobs run on every replica for the guilds its shards own. Durable one-off jobs are leased from
`scheduled_jobs`, so exactly one replica runs each one. A replica that is down leaves its slice without
scheduled work; there is no automatic shard takeover.

## Dashboard service

The dashboard is a separate service that reads the same PostgreSQL database and Redis, and calls the
bot API for anything that changes state. It needs `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`,
`DISCORD_OAUTH_REDIRECT_URI`, `DATABASE_URL`, `REDIS_URL`, `SESSION_SECRET`, `RPC_URL`, and
`RPC_INTERNAL_TOKEN`. Copy `apps/dashboard/.env.example` for a source install.

Set `ORIGIN` when running the built server behind a proxy, or set both `PROTOCOL_HEADER` and
`HOST_HEADER`. Run the dashboard and bot on the same release tag. The dashboard sets a content
security policy, signs sessions, uses `httpOnly` cookies with `sameSite: lax`, adds CSRF tokens to
forms, and checks `Origin` and `Sec-Fetch-Site` on state-changing requests.

## Building and checking a release

```sh
bun run typecheck
bun run lint
bun run test:coverage
bun run build
bun run dashboard:build
```

`bun run build` writes the bot bundle to `dist/`. `bun run dashboard:build` writes the dashboard server
to `apps/dashboard/build/`. `bun run typecheck` already includes the dashboard type check.

## Deploy and rollback

Use the drill in [deploy and rollback](./deploy-rollback.md): pre-flight evidence, build or pull, migrate,
per-slice smoke checks, and a timed rollback. The short version is to pin `LUMI_TAG`, run
`docker compose run --rm migrate`, roll one cluster at a time, and check `/healthz`, `/readyz`, the RPC
health route, the audio check, the scheduler, and the shard heartbeat before moving to the next slice.

## Load testing

Two harnesses live in `tests/load/`:

- `load.ts` sends HTTP traffic to a running bot (`bun run load:test`).
- `synthetic.ts` seeds guilds, module rows, cases, and reminders into a disposable test database, then
  measures the config, module, case, and reminder paths with a worker pool.

See [load testing](./load-testing.md) for the safety guard, flags, measured 1k and 10k results, and the
100k extrapolation. The synthetic harness does not exercise the Discord gateway; validate gateway
behaviour with [the sharding runbook](../../agents/workflows/sharding.md).

## Publishing a release

Releases are tag-driven. Pushing a tag that starts with `v`, for example `v2.1.0`, runs the Release
workflow, which:

1. Runs the typecheck and test suite against the tagged commit.
2. Builds and pushes `ghcr.io/lumi-devs/lumi-bot` and `ghcr.io/lumi-devs/lumi-dashboard` for
   `linux/amd64` and `linux/arm64`, tagged with the version, the major and minor pair, and `latest` for
   stable tags.
3. Creates a GitHub release with generated notes. A tag containing a hyphen, such as `v2.1.0-rc.1`, is
   published as a prerelease and does not move `latest`.

Pull requests never push images. Pushes to `main`, `v2/develop`, `develop`, and `release/*` publish
branch, `build-<run>`, and `sha-<commit>` tags only. If a run fails before the images are pushed, no
release is created; delete the tag, fix the commit, and tag again.
