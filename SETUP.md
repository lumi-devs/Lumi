# Setup

Docker Compose is the default install and is complete on its own. A source install (Nix or Bun) and
add-on development are in [Advanced](#advanced-source-install).

Everything below assumes a Bash shell in the repository root and the real `docker-compose.yml` in this
repository. Service names, ports, volumes, and health checks are quoted from it.

---

# Quick start (Docker)

## Step 1: Prerequisites

- Docker Engine with the Compose v2 plugin.
- A Discord application (Step 3).

```sh
docker --version
docker compose version
```

Check: the second command prints `Docker Compose version v2.x`. A `podman-compose` banner instead of a
Compose version means the Compose v2 plugin is missing.

## Step 2: Clone

```sh
git clone https://github.com/lumi-devs/Lumi.git
cd Lumi
```

Check: `ls docker-compose.yml Dockerfile apps/dashboard/Dockerfile` lists all three files.

## Step 3: Create the Discord application

1. Open <https://discord.com/developers/applications> and create an application.
2. **Bot → Token → Reset Token**, copy the token. This is `BOT_TOKEN`.
3. **Bot → Privileged Gateway Intents**: enable **Server Members**, **Message Content**, and
   **Presence**. The bot requests all three.
4. **OAuth2 → General**: copy **Client ID** and **Client Secret**. These are `DISCORD_CLIENT_ID` and
   `DISCORD_CLIENT_SECRET`.
5. **OAuth2 → Redirects**: add `http://localhost:4173/auth/callback`. Add your public
   `https://<host>/auth/callback` later if the dashboard is exposed.
6. Invite the bot with scopes `bot` and `applications.commands`:

```text
https://discord.com/api/oauth2/authorize?client_id=<CLIENT_ID>&permissions=1461294575286&scope=bot%20applications.commands
```

`1461294575286` covers every first-party module: View Channels, Send Messages, Send Messages in
Threads, Manage Messages, Attach Files, Read Message History, Manage Channels, Manage Roles, Manage
Guild, View Audit Log, Kick Members, Ban Members, Moderate Members, Manage Threads, Create Private
Threads, Manage Nicknames, Manage Webhooks, Mute/Deafen/Move Members, Connect, Speak, Stream, and Use
Voice Activity.

Check: `curl -s -H "Authorization: Bot $BOT_TOKEN" https://discord.com/api/v10/users/@me` returns
`"bot": true`. `{"message": "401: Unauthorized", "code": 0}` means the token is wrong.

## Step 4: Configure `.env`

```sh
cp .env.example .env
```

Edit `.env`. These five values are the ones that matter:

| Variable | Value |
| :--- | :--- |
| `BOT_TOKEN` | The bot token from Step 3. |
| `OWNER_IDS` | Your Discord user ID. Comma-separate more than one. |
| `POSTGRES_PASSWORD` | Any strong password. `bun run setup` can generate one later; Compose cannot start without it. |
| `REDIS_PASSWORD` | Any strong password. It must match the password inside `REDIS_URL`. |
| `RPC_INTERNAL_TOKEN` | Shared secret between the dashboard and the bot RPC. Any long random string. |

Compose also interpolates the dashboard block **before** it decides which services to start, so these
must be non-empty even for a bot-only run. Compose refuses to start at all while any `${VAR:?…}` is
empty:

| Variable | Value |
| :--- | :--- |
| `DISCORD_CLIENT_ID` | OAuth2 client ID from Step 3. |
| `DISCORD_CLIENT_SECRET` | OAuth2 client secret from Step 3. |
| `SESSION_SECRET` | Replace the example value with 32+ random bytes. |

`WEB_BASE_URL` already defaults to `http://localhost:4173` in `.env.example` and is required by
Compose. This is the shape of `.env` for the default local stack; replace every ID, token, and secret
with your own:

```env
BOT_TOKEN=your_bot_token
OWNER_IDS=123456789012345678
POSTGRES_PASSWORD=change-me-postgres
REDIS_PASSWORD=change-me-redis
REDIS_URL=redis://:change-me-redis@redis:6379/0
RPC_INTERNAL_TOKEN=change-me-rpc-token
DISCORD_CLIENT_ID=123456789012345678
DISCORD_CLIENT_SECRET=change-me-client-secret
SESSION_SECRET=change-me-32-bytes-of-random-data
WEB_BASE_URL=http://localhost:4173
DATABASE_URL=postgresql://lumi:change-me-postgres@postgres:5432/lumi
```

Compose builds `DATABASE_URL` from `POSTGRES_PASSWORD` and passes `REDIS_HOST`/`REDIS_PASSWORD`
directly, so it ignores these two lines at runtime. They are used by `bun run setup` and by a source
install: inside Compose the hosts are `postgres` and `redis`; from the host use `127.0.0.1`.

Generate secrets with:

```sh
openssl rand -base64 32
```

Check: every value above is set and no value still starts with `replace-` or `change-me` beyond your
own local test secrets.

## Step 5: Start the stack

```sh
docker compose pull
docker compose up -d
```

What Compose does, in order:

1. `postgres` (`postgres:18-alpine`) and `redis` (`redis:8-alpine`) start with health checks.
2. `migrate` runs the bot image with `bun run db:migrate:deploy`. It is a one-shot container
   (`restart: "no"`).
3. `bot` starts only after `migrate` exits `0` (`depends_on: migrate: condition:
   service_completed_successfully`) and both dependencies are healthy.
4. `dashboard` starts after `bot` is healthy.

There is no `--profile migrate` and no manual migration step in the default path. The `migrate`
service is a normal service: `docker compose up` starts it again on every start and after every pull.

Check:

```sh
docker compose ps -a
docker compose logs migrate
```

Expected: `lumi-postgres` and `lumi-redis` are `healthy`, `lumi-migrate` is `exited (0)`, `lumi-bot`
and `lumi-dashboard` are `running` or `healthy`. The migrate log ends with
`All migrations have been successfully applied.` or `No pending migrations to apply.`

## Step 6: Verify the bot

```sh
docker compose logs -f bot
```

Expected lines: `Connected to Redis`, `Connected to Database`, `RPC server listening`,
`Lumi v2 is ready!`.

```sh
curl -fsS http://127.0.0.1:8091/healthz
curl -fsS http://127.0.0.1:4173/healthz
```

- Bot: `{"ok":true,"ready":true,"checks":[…]}`, HTTP 200 when every check passes.
- Dashboard: `{"ok":true,"checks":{"redis":true,"postgres":true}}`.

In Discord, `/lumi` opens the admin panel for a server admin; enable modules there. `/ping` and
`/help` are always available.

## Step 7: Dashboard OAuth

Open <http://localhost:4173/auth/login> and sign in. The dashboard redirects to Discord with
`${WEB_BASE_URL}/auth/callback` (or `DISCORD_OAUTH_REDIRECT_URI` when set), which must be
byte-identical to the portal entry from Step 3.

For a public deployment, change both places together:

```env
WEB_BASE_URL=https://lumi.example.com
DISCORD_OAUTH_REDIRECT_URI=https://lumi.example.com/auth/callback
```

```sh
docker compose up -d dashboard
```

Compose passes `ORIGIN=$WEB_BASE_URL` to adapter-node, so the dashboard refuses to start in
production without an origin.

Check: signing in lands on the guild picker, and a guild page shows live modules.

---

# Day-2 operations

## Logs

```sh
docker compose logs -f bot
docker compose logs -f dashboard
docker compose logs -f postgres redis
docker compose ps -a
```

## Where data lives

| Volume | Mounted at | Contents |
| :--- | :--- | :--- |
| `postgres_data` | `/var/lib/postgresql` in `postgres` | The database. |
| `redis_data` | `/data` in `redis` | Sessions, locks, caches, auto-update state. |
| `lumi_data` | `/app/data` in `bot` | Installed add-ons, cloned repositories, module files. |

Bind-mounted configuration: `./config/postgresql.conf` and `./config/redis.conf`.

```sh
docker compose config --volumes
docker volume ls
```

The volume prefix is the Compose project name, which defaults to the directory name. A checkout in a
directory named `Lumi` creates `lumi_postgres_data`, `lumi_redis_data`, and `lumi_data`.

## Upgrade

Set `LUMI_TAG` in `.env` to the release tag you want, then:

```sh
docker compose pull
docker compose up -d
docker compose logs migrate
docker compose logs -f bot
```

`up -d` starts the one-shot `migrate` service again before recreating `bot`, so migrations for the new
tag run first. The dashboard should stay on the same tag as the bot.

Run migrations without touching the running services:

```sh
docker compose run --rm migrate
```

## Back up and restore

Database:

```sh
docker compose exec -T postgres pg_dump -U lumi -d lumi -Fc > "lumi-$(date +%F).dump"
docker compose exec -T postgres pg_restore -U lumi -d lumi --clean --if-exists < lumi-2026-12-08.dump
```

Add-on and module files:

```sh
docker compose cp bot:/app/data ./lumi-data-backup
tar -czf "lumi-data-$(date +%F).tar.gz" -C lumi-data-backup .
```

Stop the bot before a restore so nothing writes during `pg_restore`.

## Reset

```sh
docker compose down          # stops containers, keeps volumes
docker compose down -v       # stops containers and deletes postgres_data, redis_data, lumi_data
```

`down -v` destroys the database and every installed add-on with no recovery. Back up first if the data
matters. After a reset, `docker compose up -d` starts from an empty database and runs every migration.

---

# Advanced: source install

Use this for development, for Nix, or to run without the prebuilt images. It is not required for a
Docker deployment.

## Prerequisites

- Bun 1.4.4+ (`engines.bun`), or `nix develop` which provides Bun, Node, PostgreSQL 18, and Redis 8.
- PostgreSQL 18 and Redis 8, locally or through the Compose dependency services.
- `cairo`, `pango`, `giflib`, and `librsvg` development packages for the native `canvas` dependency.

```sh
nix develop
bun --version
```

Check: `1.4.4` or higher.

## Install

```sh
bun install
docker compose up -d postgres redis
```

Without Docker, create the role and database once:

```sh
sudo -u postgres psql <<'SQL'
CREATE USER lumi WITH PASSWORD 'lumi';
CREATE DATABASE lumi OWNER lumi;
GRANT ALL PRIVILEGES ON DATABASE lumi TO lumi;
SQL
sudo systemctl enable --now postgresql redis
```

Check:

```sh
docker compose exec postgres pg_isready -U lumi -d lumi
docker compose exec redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping'
```

Expected: `accepting connections` and `PONG`.

## Configure and migrate

```sh
cp .env.example .env
bun run setup
```

`bun run setup` writes `.env` with mode `0600`, fills defaults, generates Compose secrets, checks
connectivity, runs `prisma generate`, and runs `prisma migrate deploy`. It is safe to re-run and has
CI-friendly flags:

```sh
bun run setup --yes --token "$BOT_TOKEN" --owners "$OWNER_IDS" \
  --database-url "$DATABASE_URL" --redis-url "$REDIS_URL"
bun run setup --start-deps
bun run setup --no-docker
bun run setup --skip-migrate --skip-generate --skip-checks
bun run setup --help
```

Check, without writing files:

```sh
bun run setup:check
```

Expected tail:

```text
  Redis:    reachable
  PostgreSQL: reachable
Check only; no files were written.
```

`--check` validates the environment file, URL formats, the bot token shape, and live connectivity. It
does not call the Discord API, run migrations, or check the dashboard.

## Run

```sh
bun run dev:bot
```

Check: `Connected to Redis`, `Connected to Database`, `RPC server listening`,
`Lumi v2 is ready!`, then:

```sh
curl -fsS http://127.0.0.1:8091/readyz
curl -s  http://127.0.0.1:9090/metrics | head
```

The dashboard in development:

```sh
cp apps/dashboard/.env.example apps/dashboard/.env
# set DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET, BOT_TOKEN,
# DATABASE_URL, REDIS_URL, RPC_URL=http://127.0.0.1:8091, RPC_INTERNAL_TOKEN
bun run dashboard:dev
```

Production build of the dashboard:

```sh
bun run dashboard:build
cd apps/dashboard
PORT=4173 ORIGIN=https://lumi.example.com WEB_BASE_URL=https://lumi.example.com NODE_ENV=production bun run start
```

## Systemd unit

```ini
[Unit]
Description=Lumi Discord Bot
After=network-online.target postgresql.service redis.service
Wants=postgresql.service redis.service

[Service]
Type=simple
User=lumi
WorkingDirectory=/home/lumi/Lumi
EnvironmentFile=/home/lumi/Lumi/.env
ExecStart=/home/lumi/.bun/bin/bun run src/index.ts
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Check: `systemctl status lumi-bot` shows `active (running)` and `journalctl -u lumi-bot -n 20` contains
`Lumi v2 is ready!`.

## Add-on development

```sh
bun run addon:create my-addon
bun run addon:validate data/addons/my-addon
bun run addon:validate --all
```

A running bot picks up changes with `/owner reload module:my-addon`. `bun run addon:link <path>`
copies the add-on into `data/addons/<name>`; re-run it after editing the source, since discovery
skips symlinks. See
[docs/authoring/addon.md](docs/authoring/addon.md) and
[docs/authoring/packaging.md](docs/authoring/packaging.md).

---

# Reference

## Environment variables

Rows marked `none` in the Default column have no default. Optional variables are left empty to use
that default.

**Bot**

| Variable | Required | Default | Read by |
| :--- | :--- | :--- | :--- |
| `BOT_TOKEN` | yes | none | `src/index.ts` → `client.login` |
| `OWNER_IDS` | yes for `setup` | none | `@lumi/permits` (extra owners; the application owner is auto-detected) |
| `DATABASE_URL` | yes | none | `@lumi/db`; `prisma.config.ts` |
| `REDIS_URL` | one of | none | `src/core/redis.ts` |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | if no `REDIS_URL` | `localhost`, `6379`, none | `src/core/redis.ts` |
| `CACHE_NAMESPACE` | no | `lumi` | `createCoreServices` |
| `LOG_LEVEL` | no | `info` | `@lumi/observability` logger |
| `DEFAULT_PREFIX` | no | `,` | `@lumi/module-kit` `DefaultPrefix` |
| `RPC_HTTP_HOST` | no | `127.0.0.1` | `src/index.ts`; non-loopback requires `RPC_INTERNAL_TOKEN` |
| `RPC_HTTP_PORT` | no | `8091` | `src/index.ts` |
| `RPC_INTERNAL_TOKEN` | yes for the dashboard | none | `src/index.ts` bearer token for `/api/v1/*` |
| `METRICS_ENABLED` | no | enabled unless `false` | `src/index.ts` |
| `METRICS_PORT` | no | `9090` | `src/index.ts` |
| `METRICS_HOST` | no | `127.0.0.1` | `@lumi/observability` |
| `LEAN_MEMORY` | no | enabled unless `false` | `src/index.ts` → `createClient` |
| `TOTAL_SHARDS` / `SHARD_COUNT` | no | `1` | `src/index.ts` |
| `SHARDS_PER_CLUSTER` | no | `25` | `src/index.ts` |
| `SHARDS` | no | derived from `CLUSTER_ID` | `src/index.ts` |
| `CLUSTER_ID` | no | `0` | `src/index.ts`; unique per replica |
| `CLUSTER_PORT_OFFSET` | no | enabled unless `false` | offsets RPC/metrics ports by `CLUSTER_ID` |
| `WEB_BASE_URL` | no | `http://localhost:4173` | `modules/security/verification` links |
| `GIT_TOKEN`, `GIT_USERNAME` | no | none, `x-access-token` | add-on repository clones |
| `AUDIO_ENGINE` | no | `nodelink` | `modules/community/audio/lib/env.ts` |
| `AUTO_START_LOCAL_AUDIO_SERVER` | no | `false` | audio module |
| `LAVALINK_HOST`, `LAVALINK_PORT`, `LAVALINK_PASSWORD`, `LAVALINK_SECURE` | no | `127.0.0.1`, `2333`, `youshallnotpass`, `false` | audio module |
| `AUDIO_NODES` | no | none | audio module; `name@host:port:password:secure,…` |
| `NODELINK_CLUSTER` | no | `false` | audio module |
| `TEST_DATABASE_URL` | no | none | database-backed Vitest suites; they skip without it |

**Dashboard** (`apps/dashboard/.env`)

| Variable | Required | Default | Read by |
| :--- | :--- | :--- | :--- |
| `DISCORD_CLIENT_ID` | yes | none | `apps/dashboard/src/lib/server/env.ts` |
| `DISCORD_CLIENT_SECRET` | yes | none | same |
| `SESSION_SECRET` | yes, ≥16 chars | none | same |
| `DATABASE_URL` | yes | none | same |
| `BOT_TOKEN` | yes | none | same |
| `WEB_BASE_URL` | yes in production | `http://localhost:4173` | same; CSRF and HSTS origin |
| `DISCORD_OAUTH_REDIRECT_URI` | no | `${WEB_BASE_URL}/auth/callback` | same |
| `RPC_URL` | yes | none | same, e.g. `http://127.0.0.1:8091` |
| `RPC_INTERNAL_TOKEN` | yes | none | same |
| `REDIS_URL` | one of | none | same |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB` | if no `REDIS_URL` | `localhost`, `6379`, none, `0` | same |
| `SESSION_TTL_SECONDS` | no | `604800` | same |
| `SESSION_MAX_AGE_SECONDS` | no | `2592000` | same |
| `DASHBOARD_INSECURE_COOKIES` | no | `0` | same; `1` only for plain-HTTP production tests |
| `OWNER_IDS` | no | none | dashboard add-on and permit management; must match the bot |
| `ORIGIN` | yes in production | none | `@sveltejs/adapter-node` |
| `PROTOCOL_HEADER`, `HOST_HEADER` | alternative to `ORIGIN` | none | `apps/dashboard/src/hooks.server.ts` |
| `PORT` | no | `3000` for `bun run start` | adapter-node |
| `NODE_ENV` | no | none | cookie `Secure` flag, strict card limits |

**Compose only**, read by `docker-compose.yml` and not by application code: `POSTGRES_PASSWORD`,
`REDIS_PASSWORD`, `LUMI_TAG`, `WEB_BASE_URL`, `RPC_INTERNAL_TOKEN`, and the dashboard OAuth values.
`CONFESSIONS_PEPPER` is read by the optional `confessions` add-on from the separate `lumi-addons`
repository.

## Health endpoints

| Endpoint | Process | Success |
| :--- | :--- | :--- |
| `http://127.0.0.1:8091/healthz` | bot RPC | `200` with `{"ok":true,"ready":true,"checks":[…]}`, `503` when a check fails |
| `http://127.0.0.1:8091/readyz` | bot RPC | `200` with `{"ready":true}` once the gateway is connected |
| `http://127.0.0.1:9090/healthz` | bot metrics server | `200` with `{"ok":true,"draining":false}` |
| `http://127.0.0.1:9090/readyz` | bot metrics server | `200` with `{"ok":true}`; `503` while draining |
| `http://127.0.0.1:9090/metrics` | bot metrics server | Prometheus text (`lumi_cache_*`, `lumi_commands_executed_total`, …) |
| `http://127.0.0.1:4173/healthz` | dashboard | `200` with `{"ok":true,"checks":{"redis":true,"postgres":true}}` |

---

# Common failures

All messages below are quoted from this codebase or from the tool that emits them.

| Message | Cause | Fix |
| :--- | :--- | :--- |
| `error while interpolating services.postgres.environment.POSTGRES_PASSWORD: required variable POSTGRES_PASSWORD is missing a value: set POSTGRES_PASSWORD in .env` | Compose interpolates every `${VAR:?…}` in the file, even for services it will not start. | Set the variable in `.env`. The same applies to `REDIS_PASSWORD`, `RPC_INTERNAL_TOKEN`, `WEB_BASE_URL`, `BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `SESSION_SECRET`. |
| `dependency failed to start: container lumi-migrate exited (1)` | The migration container failed, so `bot` never started. | `docker compose logs migrate` shows the database error; fix `DATABASE_URL`/credentials and rerun. |
| `Error: P1001: Can't reach database server at \`postgres:5432\`` | `postgres` is not healthy or the password does not match `POSTGRES_PASSWORD`. | `docker compose ps postgres`, `docker compose logs postgres`. |
| `Error: connect ECONNREFUSED 127.0.0.1:6379` | Redis is not listening (source install). | `docker compose up -d redis`, then `redis-cli ping`. |
| `Error: connect ECONNREFUSED 127.0.0.1:5432` | PostgreSQL is not listening (source install). | Start PostgreSQL and recheck `pg_isready`. |
| `DATABASE_URL is not set.` | Prisma or the pool started without the variable. | Export it or fix `.env`; `prisma.config.ts` loads `.env` itself. |
| `Migrations failed. Confirm DATABASE_URL points at an empty or existing Lumi database and that the database user can create tables.` | `bun run setup` could not apply migrations. | Check the database user's privileges and that the database exists. |
| `Run setup from the Lumi repository root after \`bun install\`.` | `package.json` or `node_modules` is missing in the current directory. | `cd` to the repo root and run `bun install`. |
| `Bun version 1.2.0 is below minimum required 1.4.4.` | Bun is too old. | Upgrade Bun, or use `nix develop`. |
| `Missing OWNER_IDS.` | `OWNER_IDS` is empty and setup is non-interactive. | Set comma-separated Discord user IDs, or pass `--owners`. |
| `Bot token still contains a placeholder value.` | `.env` still has `BOT_TOKEN=replace-me`. | Paste the real token. |
| `DATABASE_URL still contains a placeholder value.` | `.env` has a placeholder URL. | Set the real `DATABASE_URL`. |
| `Fatal error` followed by `An invalid token was provided.` | `BOT_TOKEN` is empty, truncated, or prefixed with `Bot `. | Paste the token only. |
| Gateway close code `4004` | Discord rejected the token at login. | Reset the token in the portal and update `.env`. |
| `Used disallowed intents` | A privileged intent is disabled. | Enable Server Members, Message Content, and Presence. |
| `Bind for 127.0.0.1:8091 failed: port is already allocated` | Another process or a second stack owns the port. | Stop it, or change the published port in a Compose override. |
| `RPC_INTERNAL_TOKEN is required when binding RPC server to non-loopback host "0.0.0.0".` | `RPC_HTTP_HOST` is non-loopback and no token is set. | Set `RPC_INTERNAL_TOKEN`, or bind `127.0.0.1`. |
| `listen EADDRINUSE: address already in use 127.0.0.1:8091` | Two bot processes on one host. | Stop the other replica or change `RPC_HTTP_PORT`. |
| `Failed to load 1 module(s): my-module (…)` | A module failed validation, a dependency, a conflict, or its `onLoad`. | The parenthesised reason names the problem; fix or remove the module. |
| `Add-on "x" failed validation: …` | A discovered add-on failed the load-time validator. | Run `bun run addon:validate data/addons/x` and fix every blocked finding. |
| `Validation failed:` followed by `• …` lines | The dashboard rejected an add-on install. | Each line is a blocked finding; see `docs/authoring/addon.md`. |
| `Missing required environment variable SESSION_SECRET. See apps/dashboard/.env.example.` | Dashboard env is missing a required key. | Copy `apps/dashboard/.env.example` and fill every required value. |
| `SESSION_SECRET must be at least 16 characters.` | Session secret too short. | Generate 32+ random bytes. |
| `The dashboard cannot determine its public origin. Set ORIGIN=https://<host> or set PROTOCOL_HEADER and HOST_HEADER.` | `NODE_ENV=production` without an origin. | Set `ORIGIN`, or both header variables. |
| `WEB_BASE_URL is required in production; it is the origin that CSRF checks and HSTS use.` | Same as above. | Set `WEB_BASE_URL` to the public origin. |
| Discord shows `Invalid OAuth2 redirect_uri` | The configured redirect does not exactly match the portal entry. | Make `DISCORD_OAUTH_REDIRECT_URI` byte-identical to the portal value, including scheme and port. |
| Dashboard loads but lists no guilds or an empty page | The dashboard cannot reach the bot RPC, or your Discord user lacks Manage Server on the guild. | Check `RPC_URL`, `RPC_INTERNAL_TOKEN`, `curl http://127.0.0.1:8091/readyz`, and your permissions. |
