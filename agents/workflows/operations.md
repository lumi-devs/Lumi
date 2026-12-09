# Operations

## Toolchain

Use the flake:

```sh
nix develop
bun install
bun run setup
bun run typecheck
bun run test
```

`bun run setup` is the guided pre-run path: it writes `.env`, generates Compose
secrets, checks PostgreSQL/Redis, and runs Prisma generate/migrate. Use
`bun run setup:check` to validate without writing.

Bun is 1.4.4 from nixpkgs. Prisma + `pg` is the supported database path.

## Environment

See `.env.example`.

| Variable                | Purpose                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`              | `development`, `test`, or `production`. Production enables mandatory-secret checks; Compose sets `production`.                      |
| `BOT_TOKEN`             | Discord bot token. Required in production (boot exits without it).                                                                  |
| `OWNER_IDS`             | Comma-separated user IDs allowed to run owner commands.                                                                             |
| `DATABASE_URL`          | Postgres connection string. Required in production.                                                                                 |
| `DATABASE_POOL_SIZE`    | Per-process Postgres pool size (`1`–`200`, default `10`). Raise with shard concurrency, not above the database's connection budget. |
| `REDIS_URL`             | Full Redis URL. Required in production; defaults to `redis://localhost:6379/0` locally.                                             |
| `REDIS_HOST`            | Redis host when `REDIS_URL` is unset (bot and dashboard). Default `localhost`.                                                      |
| `REDIS_PORT`            | Redis port when `REDIS_URL` is unset (bot and dashboard). Default `6379`.                                                           |
| `REDIS_PASSWORD`        | Redis password when `REDIS_URL` is unset (bot and dashboard).                                                                       |
| `CACHE_NAMESPACE`       | Root cache-key namespace. Default `lumi`.                                                                                           |
| `DEFAULT_PREFIX`        | Prefix command fallback. Default `,`.                                                                                               |
| `LOG_LEVEL`             | pino level. Default `info`.                                                                                                         |
| `METRICS_ENABLED`       | Strict boolean (`true/false/1/0/yes/no`). `0` disables the metrics server.                                                          |
| `METRICS_PORT`          | `/metrics` and `/healthz` port. Default `9090`.                                                                                     |
| `RPC_HTTP_HOST`         | RPC control-server bind host. Default `127.0.0.1`.                                                                                  |
| `RPC_HTTP_PORT`         | RPC control-server port. Default `8091`.                                                                                            |
| `RPC_INTERNAL_TOKEN`    | Bearer token for every `/api/v1/*` route. Required in production and for any non-loopback bind.                                     |
| `RPC_RATE_LIMIT_MAX`    | Requests allowed per caller inside one shared window. Default `300`.                                                                |
| `RPC_RATE_LIMIT_WINDOW` | Shared window length (`60s`, `1m`, `60000`). Default `60s`.                                                                         |
| `ERROR_WEBHOOK_URL`     | Optional webhook for deduplicated error alerts (one per fingerprint per 15 minute cooldown).                                        |
| `SHUTDOWN_TIMEOUT_MS`   | Graceful-teardown budget (`20s`, `20000`). Default `20s`, max `25s`; Compose stops the bot at 30s.                                  |
| `TOTAL_SHARDS`          | Total shard count reported to Discord (alias `SHARD_COUNT`). Default `1`. Must match on every replica.                              |
| `SHARDS_PER_CLUSTER`    | Slice size used when `SHARDS` is unset. Default `25`, max `1000`.                                                                   |
| `SHARDS`                | Explicit slice such as `0-24` or `0-4,10-14`. Wins over `SHARDS_PER_CLUSTER`; ids outside `TOTAL_SHARDS` are dropped.               |
| `CLUSTER_ID`            | Replica number (`0`–`1000000`). Scopes scheduler job names, locks, and the cluster heartbeat.                                       |
| `CLUSTER_PORT_OFFSET`   | Strict boolean; when `true` (default) adds `CLUSTER_ID` to `RPC_HTTP_PORT` and `METRICS_PORT`.                                      |
| `LEAN_MEMORY`           | Strict boolean; set `false` to keep full caches. Default `true`.                                                                    |
| `LUMI_TAG`              | Container image tag used by Compose. Default `latest`.                                                                              |
| `GIT_TOKEN`             | Optional token for private addon repos over HTTPS.                                                                                  |
| `GIT_USERNAME`          | Token username; default `x-access-token`.                                                                                           |

Boolean variables accept `true/false`, `1/0`, and `yes/no` case-insensitively;
any other value fails boot with every invalid variable listed in one error.
`src/core/env.ts` validates and freezes boot configuration; a few leaf modules
read optional variables lazily (`LOG_LEVEL`, `DEFAULT_PREFIX`,
`ERROR_WEBHOOK_URL`, Redis fallbacks, `GIT_TOKEN`/`GIT_USERNAME`).

## Local services

```sh
bun run setup
docker compose up -d
bun run db:migrate:deploy
bun run db:generate
bun run dev:bot
```

Prebuilt installs pull `ghcr.io/lumi-devs/lumi-bot` and `ghcr.io/lumi-devs/lumi-dashboard`.
The one-shot `migrate` service runs before `bot` starts (`condition:
service_completed_successfully`).

`docker compose` requires `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, and
`RPC_INTERNAL_TOKEN`; setup generates them when they are missing.

## Container Images

Container images can be built locally using `bun run docker:build`:

```sh
bun run docker:build
# or manually with docker/podman:
docker build --format docker -t lumi-bot:latest -f Dockerfile .
docker build --format docker -t lumi-dashboard:latest -f apps/dashboard/Dockerfile .
```

Always use `--format docker` (or Docker Buildx) so `HEALTHCHECK` directives are preserved in the image metadata. The dashboard build uses `--ignore-scripts` to avoid unnecessary native compilation of bot-only assets like `canvas`.

## Database

- `prisma.config.ts` supplies the schema path, migrations path, and URL
  (`DATABASE_URL`).
- `bun run db:generate` after schema edits.
- `bun run db:migrate` in development.
- `bun run db:migrate:deploy` in production/CI.
- `packages/db/prisma/migrations/` is versioned; never edit an applied migration.
- The generated client uses Prisma's default `@prisma/client` output.

## Metrics

Recorded today: cache L1/L2 hits, misses, writes, evictions, invalidations,
fill duration, stale writes, command executions, economy transactions, RPC HTTP
request counts and durations, and the Node process defaults.

Metrics that do not exist (do not build alerts on them): guild, user, shard,
and active-module gauges; DB query duration/count; Redis command duration; pg
pool size/used/waiting. Shard and cluster visibility comes from the Redis
cluster heartbeat (`lumi:cluster:status:<id>`, 30 s TTL) and the `/ping`
command, not from Prometheus.

Health: `GET /healthz` on the RPC server returns `{ ok, ready, checks }`; the
metrics server's `/healthz` returns `{ ok, draining }` from the readiness
callback. Unauthenticated RPC health responses expose check names and booleans
only; authenticated requests also receive check details.
Metrics: `GET /metrics` on `METRICS_PORT`.

## Sharding

Run one process per slice, or one process for the whole shard space. The
capacity table, exact `TOTAL_SHARDS`/`SHARDS`/`CLUSTER_ID` settings per
1k/10k/50k/100k layout, identify budget, rolling deploy, rebalance, failover,
and what to watch live in [sharding.md](./sharding.md).

## Load testing

`bun run load:test` drives a running bot over HTTP
(`LOAD_TEST_BASE_URL`). `bun tests/load/synthetic.ts` seeds disposable guilds
and measures config, module, case, and reminder paths with a concurrency pool;
see [load-testing.md](../../docs/operations/load-testing.md) for the database
guard, flags, measured numbers, and the 100k extrapolation. It does not test
the Discord gateway.

## CI and release pipeline

Pull requests and branch pushes run `.github/workflows/ci.yml`:

- `lint-and-typecheck` runs `bun run lint`, `bun run typecheck`, and
  `bun run dashboard:build`.
- `unit-tests` runs `bun run test`.
- `database-tests` starts PostgreSQL 18 and Redis 8 service containers, applies
  migrations, runs the coverage suite, and uploads the coverage artifact.
- `migration-verify` applies every migration to an empty database and runs
  `bun run db:migrate:verify` to fail on schema drift.
- `build` produces the bot and dashboard bundles; `docker-bot` and
  `docker-dashboard` build both images.
- `security-scan` runs Trivy and `bun audit --audit-level=high`.

`.github/workflows/load-test.yml` is a manual `workflow_dispatch` harness.
`.github/workflows/codeql.yml` runs CodeQL and `.github/workflows/zizmor.yml`
audits workflow files.

Tag pushes matching `v*` run `.github/workflows/release.yml`: verify the tag with
typecheck and tests, publish multi-arch bot (`ghcr.io/<repo>-bot`) and dashboard
(`ghcr.io/<repo>-dashboard`) images with SBOM and provenance, then create the
GitHub release. The image tag comes from the semver tag, plus
`major.minor` and `latest`; pre-release tags do not get `latest`.

## Process lifecycle

- Addon installs may reach the npm registry to install manifest `requirements`;
  `bun add` runs with `--production --ignore-scripts --no-save`.
- SIGINT/SIGTERM: stop the metrics server, RPC server, and scheduler,
  `host.unloadAll()`, shut down Discord, close the invalidation bus, disconnect
  Prisma and the pg pool, then quit Redis.
- Teardown has a `SHUTDOWN_TIMEOUT_MS` budget (default `20s`, max `25s`); Compose
  sends SIGKILL only after `stop_grace_period: 30s`, so the drain finishes
  before the container runtime escalates.
- The scheduler starts on `clientReady` after guild sync and runs the
  `addons-autoupdate` job every minute; auto-update still respects the
  configured interval in Redis.
- One process by default. Multiple processes with disjoint `SHARDS` are
  supported: cache invalidation is pub/sub based, scheduler locks are scoped to
  `CLUSTER_ID`, and the cluster registry keeps a heartbeat per replica. See
  [sharding.md](./sharding.md).
