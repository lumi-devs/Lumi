# Setup

Lumi runs with Docker Compose. You need a Discord bot token and about ten minutes.

Everything below runs from the repository root. If you prefer to run from source instead of Docker,
see [Running from source](#running-from-source).

## Before you start

- Docker Engine with the Compose v2 plugin. Check with `docker compose version`.
- A Discord account, and permission to add bots to your server.

## 1. Create the Discord bot

1. Open <https://discord.com/developers/applications> and click **New Application**.
2. Go to **Bot**, click **Reset Token**, and copy the token. Keep it private.
3. On the same page, enable **Server Members**, **Message Content**, and **Presence** under
   **Privileged Gateway Intents**. Lumi needs all three.
4. Go to **OAuth2**, copy the **Client ID**, and create a **Client Secret**. Copy that too.
5. Under **OAuth2 → Redirects**, add `http://localhost:4173/auth/callback`. If you plan to use a
   public dashboard URL, add that too, for example `https://lumi.example.com/auth/callback`.
6. Invite the bot with this URL, replacing `<CLIENT_ID>`:

   ```text
   https://discord.com/api/oauth2/authorize?client_id=<CLIENT_ID>&permissions=1461294575286&scope=bot%20applications.commands
   ```

   Those permissions cover every built-in feature. You can remove some later if you want a smaller
   permission set.

## 2. Download Lumi

```sh
git clone https://github.com/lumi-devs/Lumi.git
cd Lumi
cp .env.example .env
```

## 3. Fill in `.env`

Open `.env` and set these values:

| Variable | What to put there |
| :--- | :--- |
| `BOT_TOKEN` | The bot token from step 1. |
| `OWNER_IDS` | Your Discord user ID. Separate several IDs with commas. |
| `POSTGRES_PASSWORD` | A strong password for the database. |
| `REDIS_PASSWORD` | A strong password for Redis. It must also appear in `REDIS_URL`. |
| `RPC_INTERNAL_TOKEN` | A long random string shared by the bot and the dashboard. |
| `DISCORD_CLIENT_ID` | The OAuth2 client ID from step 1. |
| `DISCORD_CLIENT_SECRET` | The OAuth2 client secret from step 1. |
| `SESSION_SECRET` | A long random string used to sign dashboard sessions. |

`WEB_BASE_URL` is already set to `http://localhost:4173`. Keep it for a local install and change it
if you put the dashboard on a real domain.

A complete local example:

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

Generate random values with:

```sh
openssl rand -base64 32
```

Compose reads every value above before it starts anything, so none of them can be empty, even if you
only want the bot and not the dashboard.

## 4. Start Lumi

```sh
docker compose pull
docker compose up -d
```

Compose does four things:

1. Starts PostgreSQL and Redis and waits until both are healthy.
2. Runs the database migrations once. If they fail, the bot does not start.
3. Starts the bot.
4. Starts the dashboard once the bot is healthy.

Watch it come up:

```sh
docker compose ps -a
docker compose logs -f bot
```

The bot is ready when the log shows `Connected to Redis`, `Connected to Database`,
`RPC server listening`, and `Lumi v2 is ready!`.

You can also check the health endpoints:

```sh
curl -fsS http://127.0.0.1:8091/healthz
curl -fsS http://127.0.0.1:4173/healthz
```

Both return `{"ok":true,...}` with HTTP 200 when everything is working.

In Discord, `/ping` should answer, and `/lumi` opens the server settings panel.

## 5. Sign in to the dashboard

Open <http://localhost:4173/auth/login> and sign in with Discord. If Discord reports a redirect
error, the redirect URL in the developer portal does not match `WEB_BASE_URL` exactly.

To use a real domain, set both values and restart the dashboard:

```env
WEB_BASE_URL=https://lumi.example.com
DISCORD_OAUTH_REDIRECT_URI=https://lumi.example.com/auth/callback
```

```sh
docker compose up -d dashboard
```

Add the same URL under **OAuth2 → Redirects** in the Discord developer portal.

---

# Everyday use

## Logs

```sh
docker compose logs -f bot
docker compose logs -f dashboard
docker compose logs -f postgres redis
```

## Where your data lives

| Volume | Contents |
| :--- | :--- |
| `postgres_data` | The database: settings, cases, tickets, permits, module data. |
| `redis_data` | Sessions, caches, locks, and scheduler state. |
| `lumi_data` | Installed add-ons and cloned add-on repositories. |

Compose names volumes after the folder you cloned into. A folder named `Lumi` produces
`lumi_postgres_data`, `lumi_redis_data`, and `lumi_data`.

## Updating

Set `LUMI_TAG` in `.env`, then run:

```sh
docker compose pull
docker compose up -d
```

Tag names and migration details are in [docs/operations/deployment.md](docs/operations/deployment.md#updating).

## Backups

Database:

```sh
docker compose exec -T postgres pg_dump -U lumi -d lumi -Fc > "lumi-$(date +%F).dump"
```

Add-on and module files:

```sh
docker compose cp bot:/app/data ./lumi-data-backup
tar -czf "lumi-data-$(date +%F).tar.gz" -C lumi-data-backup .
```

To restore the database, stop the bot first, then:

```sh
docker compose exec -T postgres pg_restore -U lumi -d lumi --clean --if-exists < lumi-2026-12-08.dump
```

## Starting over

```sh
docker compose down       # stop everything, keep data
docker compose down -v    # stop everything and delete the database, cache, and add-ons
```

`down -v` cannot be undone. Back up first if the data matters. After that, `docker compose up -d`
creates an empty database and runs all migrations.

---

# Running from source

Use this if you are developing Lumi or do not want to use the prebuilt images.

## What you need

- Bun 1.4.4 or newer, or `nix develop`, which provides Bun, Node, PostgreSQL 18, and Redis 8.
- PostgreSQL 18 and Redis 8, either local or from the Compose file.
- `cairo`, `pango`, `giflib`, and `librsvg` if you build the native `canvas` dependency yourself.

```sh
nix develop
bun --version
```

## Install and configure

```sh
bun install
docker compose up -d postgres redis
cp .env.example .env
bun run setup
```

`bun run setup` writes `.env` with restrictive permissions, fills in defaults, generates secrets,
checks that PostgreSQL and Redis are reachable, generates the Prisma client, and applies migrations.
You can run it again safely.

It also has flags for unattended installs:

```sh
bun run setup --yes --token "$BOT_TOKEN" --owners "$OWNER_IDS" \
  --database-url "$DATABASE_URL" --redis-url "$REDIS_URL"
bun run setup --start-deps
bun run setup --no-docker
bun run setup --skip-migrate --skip-generate --skip-checks
bun run setup --help
```

To check the configuration without writing anything:

```sh
bun run setup:check
```

## Run the bot

```sh
bun run dev:bot
```

The dashboard in development:

```sh
cp apps/dashboard/.env.example apps/dashboard/.env
# set DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET, BOT_TOKEN,
# DATABASE_URL, REDIS_URL, RPC_URL=http://127.0.0.1:8091, RPC_INTERNAL_TOKEN
bun run dashboard:dev
```

A production build of the dashboard:

```sh
bun run dashboard:build
cd apps/dashboard
PORT=4173 ORIGIN=https://lumi.example.com WEB_BASE_URL=https://lumi.example.com NODE_ENV=production bun run start
```

## Run it as a service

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

## Add-on development

```sh
bun run addon:create my-addon
bun run addon:validate data/addons/my-addon
bun run addon:validate --all
```

A running bot picks up changes after `/owner reload module:my-addon`. `bun run addon:link <path>`
copies the add-on into `data/addons/<name>`; run it again after editing the source. See
[docs/authoring/addon.md](docs/authoring/addon.md) and
[docs/authoring/packaging.md](docs/authoring/packaging.md).

---

# Environment reference

## Bot

| Variable | Required | Default | What it does |
| :--- | :--- | :--- | :--- |
| `BOT_TOKEN` | yes | none | Token used to log in to Discord. |
| `OWNER_IDS` | yes for setup | none | Extra bot owners. The application owner is detected automatically. |
| `DATABASE_URL` | yes | none | PostgreSQL connection string. |
| `REDIS_URL` | one of | none | Redis connection string. |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | if no `REDIS_URL` | `localhost`, `6379`, none | Redis connection parts. |
| `CACHE_NAMESPACE` | no | `lumi` | Prefix for cache keys. |
| `LOG_LEVEL` | no | `info` | `debug`, `info`, `warn`, or `error`. |
| `DEFAULT_PREFIX` | no | `,` | Prefix for text commands. |
| `RPC_HTTP_HOST` | no | `127.0.0.1` | Address the dashboard API listens on. Non-loopback addresses require `RPC_INTERNAL_TOKEN`. |
| `RPC_HTTP_PORT` | no | `8091` | Port for the dashboard API. |
| `RPC_INTERNAL_TOKEN` | yes for the dashboard | none | Shared secret for the dashboard API. |
| `METRICS_ENABLED` | no | on | Set to `false` to disable Prometheus metrics. |
| `METRICS_PORT` | no | `9090` | Metrics and health port. |
| `METRICS_HOST` | no | `127.0.0.1` | Metrics bind address. |
| `LEAN_MEMORY` | no | on | Reduces memory use by disabling large caches. Set to `false` to keep them. |
| `TOTAL_SHARDS` / `SHARD_COUNT` | no | `1` | Number of gateway shards. |
| `SHARDS_PER_CLUSTER` | no | `25` | Shards handled by one process. |
| `SHARDS` | no | derived from `CLUSTER_ID` | Shard list for this replica. |
| `CLUSTER_ID` | no | `0` | Unique number for each replica. |
| `CLUSTER_PORT_OFFSET` | no | on | Offsets RPC and metrics ports by `CLUSTER_ID`. |
| `WEB_BASE_URL` | no | `http://localhost:4173` | Public URL used in verification links. |
| `GIT_TOKEN`, `GIT_USERNAME` | no | none, `x-access-token` | Credentials for private add-on repositories. |
| `AUDIO_ENGINE` | no | `nodelink` | Audio backend. |
| `AUTO_START_LOCAL_AUDIO_SERVER` | no | `false` | Start a local audio server with the bot. |
| `LAVALINK_HOST`, `LAVALINK_PORT`, `LAVALINK_PASSWORD`, `LAVALINK_SECURE` | no | `127.0.0.1`, `2333`, `youshallnotpass`, `false` | Audio server connection. |
| `AUDIO_NODES` | no | none | Extra audio nodes as `name@host:port:password:secure,...`. |
| `NODELINK_CLUSTER` | no | `false` | Enable NodeLink cluster mode. |
| `TEST_DATABASE_URL` | no | none | Database used by integration tests. Those tests skip without it. |

## Dashboard

These live in `apps/dashboard/.env` for a source install. Compose passes them from the root `.env`.

| Variable | Required | Default | What it does |
| :--- | :--- | :--- | :--- |
| `DISCORD_CLIENT_ID` | yes | none | OAuth2 client ID. |
| `DISCORD_CLIENT_SECRET` | yes | none | OAuth2 client secret. |
| `SESSION_SECRET` | yes, at least 16 characters | none | Signs session cookies. |
| `DATABASE_URL` | yes | none | PostgreSQL connection string. |
| `BOT_TOKEN` | yes | none | Used to read Discord data for the dashboard. |
| `WEB_BASE_URL` | yes in production | `http://localhost:4173` | Public URL; used for CSRF checks and HSTS. |
| `DISCORD_OAUTH_REDIRECT_URI` | no | `${WEB_BASE_URL}/auth/callback` | OAuth2 redirect URL. |
| `RPC_URL` | yes | none | Bot API address, for example `http://127.0.0.1:8091`. |
| `RPC_INTERNAL_TOKEN` | yes | none | Must match the bot. |
| `REDIS_URL` | one of | none | Redis connection string. |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB` | if no `REDIS_URL` | `localhost`, `6379`, none, `0` | Redis connection parts. |
| `SESSION_TTL_SECONDS` | no | `604800` | Session lifetime. |
| `SESSION_MAX_AGE_SECONDS` | no | `2592000` | Maximum cookie age. |
| `DASHBOARD_INSECURE_COOKIES` | no | `0` | Set to `1` only for plain-HTTP production tests. |
| `OWNER_IDS` | no | none | Bot owner IDs for admin pages. Must match the bot. |
| `ORIGIN` | yes in production | none | Public origin for the Node adapter. |
| `PROTOCOL_HEADER`, `HOST_HEADER` | alternative to `ORIGIN` | none | Used when a proxy sets the origin headers. |
| `PORT` | no | `3000` | Port for `bun run start`. |
| `NODE_ENV` | no | none | Enables secure cookies and strict limits in production. |

Compose also reads `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `LUMI_TAG`, `WEB_BASE_URL`,
`RPC_INTERNAL_TOKEN`, and the dashboard OAuth values directly from `.env`.
`CONFESSIONS_PEPPER` is read by the optional confessions add-on from the separate
[lumi-addons](https://github.com/lumi-devs/lumi-addons) repository.

## Health endpoints

| Endpoint | What it reports |
| :--- | :--- |
| `http://127.0.0.1:8091/healthz` | Bot and dependencies. `200` when every check passes, `503` otherwise. |
| `http://127.0.0.1:8091/readyz` | `200` once the bot is connected to Discord. |
| `http://127.0.0.1:9090/healthz` | Metrics server health. |
| `http://127.0.0.1:9090/readyz` | Metrics server readiness; `503` while draining. |
| `http://127.0.0.1:9090/metrics` | Prometheus metrics. |
| `http://127.0.0.1:4173/healthz` | Dashboard and its Redis and PostgreSQL connections. |

---

# Troubleshooting

| Message | What it means | Fix |
| :--- | :--- | :--- |
| `required variable POSTGRES_PASSWORD is missing a value` | A required value in `.env` is empty. | Fill in the named variable. The same applies to `REDIS_PASSWORD`, `RPC_INTERNAL_TOKEN`, `WEB_BASE_URL`, `BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `SESSION_SECRET`. |
| `dependency failed to start: container lumi-migrate exited (1)` | Migrations failed, so the bot did not start. | Run `docker compose logs migrate` to see the database error. |
| `Error: P1001: Can't reach database server at postgres:5432` | PostgreSQL is not running, or the password does not match. | Check `docker compose ps postgres` and `docker compose logs postgres`. |
| `Error: connect ECONNREFUSED 127.0.0.1:6379` | Redis is not running. | Start it with `docker compose up -d redis`. |
| `Error: connect ECONNREFUSED 127.0.0.1:5432` | PostgreSQL is not running. | Start it and check `pg_isready`. |
| `DATABASE_URL is not set.` | The bot has no database connection string. | Set `DATABASE_URL` in `.env`. |
| `Bun version 1.2.0 is below minimum required 1.4.4.` | Bun is too old. | Upgrade Bun, or use `nix develop`. |
| `Bot token still contains a placeholder value.` | `.env` still has a sample token. | Paste the real token. |
| `An invalid token was provided.` | `BOT_TOKEN` is wrong, empty, or has `Bot ` in front. | Paste the token exactly as Discord shows it. |
| Gateway close code `4004` | Discord rejected the token. | Reset the token in the developer portal and update `.env`. |
| `Used disallowed intents` | A privileged intent is off. | Enable Server Members, Message Content, and Presence. |
| `address already in use 127.0.0.1:8091` | Another process is using the dashboard API port. | Stop it or change `RPC_HTTP_PORT`. |
| `RPC_INTERNAL_TOKEN is required when binding RPC server to non-loopback host` | The API is exposed without a secret. | Set `RPC_INTERNAL_TOKEN`, or bind to `127.0.0.1`. |
| `Failed to load 1 module(s)` | A module failed validation or could not start. | The message names the module and the reason. Fix or remove it. |
| `Add-on "x" failed validation` | An installed add-on failed the loader checks. | Run `bun run addon:validate data/addons/x` and fix the reported issues. |
| `Missing required environment variable SESSION_SECRET` | The dashboard environment is incomplete. | Copy `apps/dashboard/.env.example` and fill in every required value. |
| `SESSION_SECRET must be at least 16 characters.` | The session secret is too short. | Generate a longer value. |
| `The dashboard cannot determine its public origin.` | Production mode without an origin. | Set `ORIGIN`, or both `PROTOCOL_HEADER` and `HOST_HEADER`. |
| `Invalid OAuth2 redirect_uri` | The redirect URL does not match the developer portal. | Make them identical, including scheme and port. |
| Dashboard is empty or shows no servers | The dashboard cannot reach the bot, or your Discord account lacks Manage Server on that server. | Check `RPC_URL`, `RPC_INTERNAL_TOKEN`, and `curl http://127.0.0.1:8091/readyz`. |
