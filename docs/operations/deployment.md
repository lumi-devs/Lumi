# Deployment

This page is for running Lumi on a server. If you only want a local install, [SETUP.md](../SETUP.md)
covers that.

## Requirements

- A Discord application with the **Server Members**, **Message Content**, and **Presence** intents
  enabled.
- PostgreSQL 18 or newer and Redis 8 or newer. A single Redis endpoint is enough.
- Docker with Compose v2, or Bun 1.4.4 or newer if you run from source.
- About 1 GB of memory for the bot, database, cache, and dashboard together.

## Docker Compose

Copy `.env.example` to `.env` and fill in:

- `BOT_TOKEN`, `OWNER_IDS`
- `POSTGRES_PASSWORD`, `REDIS_PASSWORD`
- `RPC_INTERNAL_TOKEN`, used by the dashboard to call the bot
- `WEB_BASE_URL`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET`

Compose reads all of these even if you only start the bot, so none can be empty.

Pin `LUMI_TAG` to a release instead of `latest` so a restart cannot change the version under you.
`latest` is the newest release; a version like `2.0.0`, a branch like `v2-develop`, a CI build like
`build-1234`, or a commit SHA also works. The bot and dashboard images use the same tag.

```sh
docker compose pull
docker compose up -d
docker compose logs -f bot
```

Startup order is handled for you: PostgreSQL and Redis first, then the one-shot `migrate` service,
then the bot once migrations exit cleanly, then the dashboard.

The bot image bundles the compiled bot and keeps the Prisma CLI and native `canvas` bindings for
migrations and image rendering. Development and frontend packages are removed from the image.

## Updating

`LUMI_TAG` picks the image version. The bot and dashboard images are published with the same tags:

- `latest`: newest stable release.
- `2.0.0` or `2.0`: a specific release.
- `v2-develop`: the tip of that branch, useful for testing.
- `build-1234`: one CI build, where the number is the workflow run.
- a commit SHA: one exact commit.

Set the tag in `.env`, then:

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

Each push to `v2/develop` publishes `v2-develop`, `build-<run>`, and `sha-<commit>` image tags, so a
specific build can be pinned even before it becomes a release.

## Health and metrics

The bot exposes three endpoints on `METRICS_PORT`, which defaults to `9090`.

| Endpoint | Use it for | Healthy response |
| :--- | :--- | :--- |
| `GET /healthz` | Liveness | `200` with `{"ok":true,"draining":false}` |
| `GET /readyz` | Readiness | `200` with `{"ok":true}`; `503` while shutting down |
| `GET /metrics` | Prometheus | Text metrics such as `lumi_cache_hits_total` and `lumi_commands_executed_total` |

Point your orchestrator's liveness probe at `/healthz` and its readiness probe at `/readyz`. On
`SIGINT` or `SIGTERM` the bot stops accepting traffic immediately, finishes running jobs and module
cleanup, then exits.

The dashboard answers on `http://<host>:4173/healthz` with the status of its Redis and PostgreSQL
connections. The bot's dashboard API answers on port `8091`.

## Replicas and sharding

There is no separate orchestrator. Run more bot containers, each with its own shard slice:

| Variable | Meaning |
| :--- | :--- |
| `TOTAL_SHARDS` | Total shards reported to Discord. `SHARD_COUNT` is accepted too. |
| `SHARDS` | Shards this replica handles, for example `0-4,10-14`. |
| `CLUSTER_ID` | Unique number for this replica. It scopes job names, locks, ports, and the heartbeat row. |

Without `SHARDS`, a replica works out its slice from `CLUSTER_ID` and `SHARDS_PER_CLUSTER`. Give each
replica a different `CLUSTER_ID`; two replicas with the same number will fight over the same locks.

Every replica runs every due scheduled task, but each task only touches the guilds its shards can see.

## The dashboard

The dashboard is a separate service that reads the same PostgreSQL database and Redis, and calls the
bot API for anything that changes state.

- For a source install, copy `apps/dashboard/.env.example` to `apps/dashboard/.env` and fill it in.
  It needs `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_OAUTH_REDIRECT_URI`,
  `DATABASE_URL`, `REDIS_URL`, `SESSION_SECRET`, `RPC_URL`, and `RPC_INTERNAL_TOKEN`.
- When running the built server behind a proxy, set `ORIGIN`, or both `PROTOCOL_HEADER` and
  `HOST_HEADER`.
- Run the dashboard and the bot on the same release tag.

The dashboard sets a strict content security policy, signs sessions with an HMAC, uses `httpOnly`
cookies with `sameSite: lax`, adds CSRF tokens to forms, and checks `Origin` and `Sec-Fetch-Site` on
every request that changes data.

## Building and checking a release

```sh
bun run typecheck
bun run dashboard:typecheck
bun run lint
bun run test
bun run build
bun run dashboard:build
```

`bun run build` writes the bot bundle to `dist/`. `bun run dashboard:build` writes the dashboard
server to `apps/dashboard/build/`.
