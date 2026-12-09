# Deployment

This page is for running Lumi on a server. If you only want a local install, [SETUP.md](../SETUP.md)
covers that.

## Requirements

- A Discord application with the **Server Members**, **Message Content**, and **Presence** intents
  enabled.
- PostgreSQL 18 or newer and Redis 8 or newer. A single Redis endpoint is enough.
- Docker with Compose v2, or Bun 1.4.4 or newer if you run from source.
- About 1 GB of memory for the single-node bot, database, cache, and dashboard
  together. The 100k/100-shard profile runs four bot processes with their own
  2 GB ceilings; size the host for the sum, not the single-node figure.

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

The full capacity model, exact layouts, identify budget, rolling deploy, and
failover procedure live in
[sharding.md](../../agents/workflows/sharding.md). The short version:

| Variable | Meaning |
| :--- | :--- |
| `TOTAL_SHARDS` | Total shards reported to Discord. `SHARD_COUNT` is accepted too. Must be identical on every process. |
| `SHARDS_PER_CLUSTER` | Slice size used when `SHARDS` is unset. Default `25`. |
| `SHARDS` | Explicit shard slice for this replica, for example `25-49`. Wins over `SHARDS_PER_CLUSTER`. |
| `CLUSTER_ID` | Unique number for this replica. It scopes job names, locks, and the heartbeat row. |
| `CLUSTER_PORT_OFFSET` | Adds `CLUSTER_ID` to the RPC and metrics ports. Default `true`; the Compose scale profile sets `false` and assigns ports explicitly. |

Every slice must be disjoint and the union must be exactly `0..TOTAL_SHARDS-1`.
Never start a replica whose slice is outside `TOTAL_SHARDS`; an explicit
out-of-range `SHARDS` value falls back to shard `0`.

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

The profile is opt-in and does not change `docker compose up -d`, which still
runs the single-node `bot`. Do not run both: they would identify shard 0 twice.
Per-cluster metrics ports are `9091-9094`; RPC ports are `8092-8095`.

Point every cluster at the same external audio node(s) via `AUDIO_NODES` and
leave `AUTO_START_LOCAL_AUDIO_SERVER=false`; four managed audio servers would
fight over the same port. Add-on updates are safe across clusters: the
downloader takes a global `NX` lock in Redis. The `/app/data` volume is shared,
so an add-on install is visible to every cluster.

Every replica runs every due scheduled task, but each task only touches the
guilds its shards can see. A replica that is down leaves its slice without
scheduled work; there is no automatic shard takeover.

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
bun run test:coverage
bun run build
bun run dashboard:build
```

`bun run build` writes the bot bundle to `dist/`. `bun run dashboard:build` writes the dashboard
server to `apps/dashboard/build/`.

## Deploy and rollback

Use the drill in [deploy-rollback.md](./deploy-rollback.md): pre-flight evidence,
build/tag, migrate, per-slice smoke, and a timed rollback to the previous image.
The short version is pin `LUMI_TAG`, run `docker compose run --rm migrate`, roll
one cluster at a time, and verify `/healthz`, `/readyz`, the RPC health checks,
the audio check, the scheduler lease, and the shard heartbeat before moving on.

## Load testing

Two harnesses live in `tests/load/`:

- `load.ts` sends HTTP traffic to a running bot (`bun run load:test`).
- `synthetic.ts` seeds guilds, module rows, cases, and reminders into a
  disposable test database and measures the config, module, case, and reminder
  queue paths with a worker pool.

See [load-testing.md](./load-testing.md) for the safety guard, flags, measured
1k/10k numbers, and the 100k extrapolation. The synthetic harness does not
exercise the Discord gateway; use
[sharding.md](../../agents/workflows/sharding.md) for gateway validation.

## Publishing a release

Releases are tag-driven. Pushing a tag that starts with `v` (for example `v2.0.0`) runs the
`Release` workflow, which:

1. Runs the typecheck and the test suite against the tagged commit.
2. Builds and pushes `ghcr.io/lumi-devs/lumi-bot` and `ghcr.io/lumi-devs/lumi-dashboard` for
   `linux/amd64` and `linux/arm64`, tagged with the version, the major/minor pair, and `latest`
   for stable tags.
3. Creates a GitHub release with generated notes. Tags containing a hyphen, such as
   `v2.0.0-rc.1`, are published as prereleases and do not move `latest`.

Pull requests never push images. Pushes to `main`, `v2/develop`, `develop`, and `release/*`
publish branch, `build-<run>`, and `sha-<commit>` tags only.

If a run fails before the images are pushed, no release is created. Delete the tag, fix the
commit, and tag again.
