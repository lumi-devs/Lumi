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

| Variable             | Purpose                                                              |
| -------------------- | -------------------------------------------------------------------- |
| `BOT_TOKEN`          | Discord bot token (required; boot exits without it).                 |
| `OWNER_IDS`          | Comma-separated user IDs allowed to run owner commands.              |
| `DATABASE_URL`       | Postgres connection string (required by bot, Prisma, and dashboard). |
| `REDIS_URL`          | Full Redis URL; takes precedence over the discrete vars below.       |
| `REDIS_HOST`         | Redis host when `REDIS_URL` is unset. Default `localhost`.           |
| `REDIS_PORT`         | Redis port when `REDIS_URL` is unset. Default `6379`.                |
| `REDIS_PASSWORD`     | Redis password when `REDIS_URL` is unset.                            |
| `CACHE_NAMESPACE`    | Root cache-key namespace. Default `lumi`.                            |
| `DEFAULT_PREFIX`     | Prefix command fallback. Default `,`.                                |
| `LOG_LEVEL`          | pino level. Default `info`.                                          |
| `METRICS_ENABLED`    | Set to `false` to disable the metrics server.                        |
| `METRICS_PORT`       | `/metrics` and `/healthz` port. Default `9090`.                      |
| `RPC_HTTP_HOST`      | RPC control-server bind host. Default `127.0.0.1`.                   |
| `RPC_HTTP_PORT`      | RPC control-server port. Default `8091`.                             |
| `RPC_INTERNAL_TOKEN` | Bearer token for `/api/v1/*`; required for any non-loopback use.     |
| `LUMI_TAG`           | Container image tag used by Compose. Default `latest`.               |
| `GIT_TOKEN`          | Optional token for private addon repos over HTTPS.                   |
| `GIT_USERNAME`       | Token username; default `x-access-token`.                            |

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

Recorded today: cache hit/miss/negative/write/eviction/invalidation, cache fill
duration, stale writes, guild/user/shard/active-module gauges, command
executions, and RPC HTTP request counts and latency.

The registry also defines DB query duration/count, Redis command duration, pg
pool size/used/waiting, and economy transaction metrics. Those are declared but
not yet instrumented.

Health: `GET /healthz` on the RPC server returns `{ ok, ready, checks }`; the
metrics server's `/healthz` returns `{ ok }` from the readiness callback.
Unauthenticated RPC health responses expose check names and booleans only;
authenticated requests also receive check details.
Metrics: `GET /metrics` on `METRICS_PORT`.

## Process lifecycle

- Addon installs may reach the npm registry to install manifest `requirements`;
  `bun add` runs with `--production --ignore-scripts --no-save`.
- SIGINT/SIGTERM: stop the metrics server, RPC server, and scheduler,
  `host.unloadAll()`, shut down Discord, close the invalidation bus, disconnect
  Prisma and the pg pool, then quit Redis.
- The scheduler starts on `clientReady` after guild sync and runs the
  `addons-autoupdate` job every minute; auto-update still respects the
  configured interval in Redis.
- One process today. Cache invalidation is pub/sub based, so multiple replicas can
  be added without changing cache keys.
