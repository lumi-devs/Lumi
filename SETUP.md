# Setup

Lumi is a Bun Discord bot with PostgreSQL, Redis, and an optional SvelteKit dashboard. Docker Compose starts the four long-running services with two commands; a source install runs the same code from the repository.

Everything below runs from the repository root. To run without containers, see [Running from source](#running-from-source).

## Before you start

- Docker Engine with the Compose v2 plugin. Check with `docker compose version`.
- Git, to clone the repository.
- A Discord account with **Manage Server** on the server where you will add the bot.
- A Discord application. You create it in step 1.

Compose refuses to start until these `.env` values are non-empty: `BOT_TOKEN`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `RPC_INTERNAL_TOKEN`, `WEB_BASE_URL`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `SESSION_SECRET`. `OWNER_IDS` is optional at runtime but required by `bun run setup`.

## 1. Create the Discord application

1. Open <https://discord.com/developers/applications> and click **New Application**.
2. Go to **Bot**, click **Reset Token**, and copy the token. Keep it private.
3. Under **Privileged Gateway Intents**, enable **Server Members** and **Message Content**. Lumi always requests both. Enable **Presence** only if you run with `LEAN_MEMORY=false`, because the lean client never requests the presence intent.
4. Go to **OAuth2**, copy the **Client ID**, and create a **Client Secret**. Copy both.
5. Under **OAuth2 → Redirects**, add `http://localhost:4173/auth/callback`. Add your production URL as well if the dashboard will have one, for example `https://lumi.example.com/auth/callback`.
6. Invite the bot with this URL, replacing `<CLIENT_ID>`:

   ```text
   https://discord.com/api/oauth2/authorize?client_id=<CLIENT_ID>&permissions=1461294575286&scope=bot%20applications.commands
   ```

   The permission value covers the common commands: kick, ban, manage channels, manage roles, moderate members, manage messages, manage threads, manage webhooks, voice moderation, and nickname changes. It does not include Add Reactions, Embed Links, Create Public Threads, Use External Emojis, or Set Voice Channel Status, which a few features request. Grant those in **Server Settings → Roles** if a command reports a missing permission.

## 2. Download Lumi

Clone the repository and work from its root for every command on this page. Git must be on `PATH`. The `.env.example` copy is the template you edit in step 3; keep the file out of version control, because it holds tokens and passwords.

```sh
git clone https://github.com/lumi-devs/Lumi.git
cd Lumi
cp .env.example .env
```

## 3. Fill in `.env`

Compose reads `.env` for interpolation. Set these values:

| Variable                | What to put there                                                         |
| :---------------------- | :------------------------------------------------------------------------ |
| `BOT_TOKEN`             | The bot token from step 1.                                                |
| `OWNER_IDS`             | Your Discord user ID. Separate several IDs with commas.                   |
| `POSTGRES_PASSWORD`     | A strong password for the database container.                             |
| `REDIS_PASSWORD`        | A strong password for Redis. Compose also builds `REDIS_URL` from it.     |
| `RPC_INTERNAL_TOKEN`    | A long random string shared by the bot and the dashboard.                 |
| `DISCORD_CLIENT_ID`     | The OAuth2 client ID from step 1.                                         |
| `DISCORD_CLIENT_SECRET` | The OAuth2 client secret from step 1.                                     |
| `SESSION_SECRET`        | At least 16 characters, used to sign dashboard session cookies.           |
| `WEB_BASE_URL`          | `http://localhost:4173` for a local install, or the public dashboard URL. |

A complete local example:

```env
BOT_TOKEN=your_bot_token
OWNER_IDS=123456789012345678
POSTGRES_PASSWORD=change-me-postgres
REDIS_PASSWORD=change-me-redis
RPC_INTERNAL_TOKEN=change-me-rpc-token
DISCORD_CLIENT_ID=123456789012345678
DISCORD_CLIENT_SECRET=change-me-client-secret
SESSION_SECRET=change-me-32-bytes-of-random-data
WEB_BASE_URL=http://localhost:4173
```

Generate random values with:

```sh
openssl rand -base64 32
```

`DATABASE_URL` and `REDIS_URL` also live in `.env`, but Compose ignores them for its containers: it builds both URLs from `POSTGRES_PASSWORD` and `REDIS_PASSWORD` and the service hostnames. They matter for `bun run setup` and for source installs.

## 4. Start Lumi

```sh
docker compose pull
docker compose up -d
```

Compose does four things:

1. Starts PostgreSQL and Redis and waits until both are healthy.
2. Runs the database migrations once in the `migrate` service.
3. Starts the bot after migrations succeed.
4. Starts the dashboard after the bot reports healthy.

Watch it come up:

```sh
docker compose ps -a
docker compose logs -f bot
```

The bot is ready when the log shows `Connected to Redis`, `Connected to Database`, `RPC server listening`, and `Lumi v2 is ready!`.

Check the health endpoints:

```sh
curl -fsS http://127.0.0.1:8091/healthz
curl -fsS http://127.0.0.1:4173/healthz
```

Both return `{"ok":true,...}` with HTTP 200 when dependencies are reachable. In Discord, `/ping` answers, and an administrator can open the settings hub with `/lumi`.

## 5. Sign in to the dashboard

Open <http://localhost:4173/auth/login> and sign in with Discord. If Discord reports a redirect error, the URL registered in the developer portal does not match `WEB_BASE_URL` exactly.

To use a real domain, set both values and restart the dashboard:

```env
WEB_BASE_URL=https://lumi.example.com
DISCORD_OAUTH_REDIRECT_URI=https://lumi.example.com/auth/callback
```

```sh
docker compose up -d dashboard
```

Add the same URL under **OAuth2 → Redirects** in the Discord developer portal. `DISCORD_OAUTH_REDIRECT_URI` defaults to `${WEB_BASE_URL}/auth/callback`, so setting it is only necessary when the redirect differs from that default.

---

# Everyday use

The commands below assume you are in the repository root and that `docker compose` reads the same `.env` you configured. They cover logs, storage, updates, backups, and a full reset. None of them deletes data unless you pass `-v` or run the restore command yourself.

## View logs

Logs go to the Docker json-file driver with a 10 MB × 3 rotation per service. Service names are `postgres`, `redis`, `migrate`, `bot`, and `dashboard`. Set `LOG_LEVEL` to `debug` when you need more detail, then read the service you care about:

```sh
docker compose logs -f bot
docker compose logs -f dashboard
docker compose logs -f postgres redis
```

## Where your data lives

| Volume          | Contents                                                                       |
| :-------------- | :----------------------------------------------------------------------------- |
| `postgres_data` | The database: settings, cases, tickets, permits, module data.                  |
| `redis_data`    | Sessions, caches, locks, and scheduler state.                                  |
| `lumi_data`     | Installed add-ons, cloned add-on repositories, and module files under `data/`. |

Compose names volumes after the folder you cloned into. A folder named `Lumi` produces `lumi_postgres_data` and `lumi_redis_data`. The `lumi_data` volume uses an explicit name and is not prefixed.

## Update the stack

Set `LUMI_TAG` in `.env` to the release you want, then run:

```sh
docker compose pull
docker compose up -d
```

The one-shot `migrate` service applies pending migrations before the new bot starts. Tag names and migration details are in [docs/operations/deployment.md](docs/operations/deployment.md#updating). For a source install, pull the repository and run `bun install`, `bun run db:generate`, and `bun run db:migrate:deploy` before restarting the process.

## Back up and restore

Back up two things: the PostgreSQL database, and the `lumi_data` volume that holds add-ons and module files. Run the database dump while the bot is running; it is a consistent snapshot:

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

## Reset the installation

```sh
docker compose down       # stop everything, keep data
docker compose down -v    # stop everything and delete the database, cache, and add-ons
```

`down -v` cannot be undone. Back up first if the data matters. After that, `docker compose up -d` creates an empty database and runs all migrations from zero, and the bot re-registers its commands the next time it connects.

## Scaling across processes

The default `bot` service runs every shard in one process. For more than one process, start the `scale` profile instead: it defines `cluster-1` through `cluster-4`, each with its own shard slice and ports.

```sh
docker compose --profile scale up -d cluster-1 cluster-2 cluster-3 cluster-4
```

Do not start `bot` alongside the cluster services; they own every shard, and a second process on shard 0 would take over the session. The cluster services default to `TOTAL_SHARDS=100`; set it and the per-cluster slices with `CLUSTER_1_SHARDS` through `CLUSTER_4_SHARDS` when your shard count differs. Each cluster must have a unique `CLUSTER_ID`; the Compose file sets those. When you run several processes outside Compose, also set `CLUSTER_ID` (0, 1, 2, …) and leave `CLUSTER_PORT_OFFSET` at its default so the RPC and metrics ports do not collide.

---

# Running from source

Use this if you are developing Lumi or do not want to use the prebuilt images. A source install runs the same entrypoint and migrations as the containers; only the process manager and the dependency hosting differ. Run the commands in this section from the repository root.

## What you need

- Bun 1.4.4 or newer. `nix develop` provides Bun, Node, PostgreSQL, Redis, Prisma engines, Biome, and ffmpeg from the pinned nixpkgs input.
- PostgreSQL and Redis, either installed locally or started from the Compose file.
- Cairo, Pango, giflib, librsvg, and libjpeg development headers if `bun install` cannot use a prebuilt `canvas` binary. The bot image installs these packages.

```sh
nix develop
bun --version
```

## Install and configure

```sh
bun install
cp .env.example .env
```

Pick database and Redis credentials and write them into `.env` before starting anything. The database password, the password in `DATABASE_URL`, and the Redis password in `REDIS_URL` must agree:

```env
BOT_TOKEN=your_bot_token
OWNER_IDS=123456789012345678
POSTGRES_PASSWORD=change-me-postgres
DATABASE_URL=postgresql://lumi:change-me-postgres@127.0.0.1:5432/lumi
REDIS_PASSWORD=change-me-redis
REDIS_URL=redis://:change-me-redis@127.0.0.1:6379/0
RPC_INTERNAL_TOKEN=change-me-rpc-token
```

Then start the dependencies and let the setup script check connectivity, generate the Prisma client, and apply migrations:

```sh
docker compose up -d postgres redis
bun run setup --no-docker
```

`bun run setup` writes `.env` with mode `0600`, keeps unrelated keys, fills defaults, checks PostgreSQL and Redis, runs `prisma generate`, and runs `prisma migrate deploy`. It can run again safely. It requires `bun install` to have created `node_modules`, and it stops if `BOT_TOKEN` or `OWNER_IDS` is missing.

Useful flags:

```sh
bun run setup --yes --token "$BOT_TOKEN" --owners "$OWNER_IDS" \
  --database-url "$DATABASE_URL" --redis-url "$REDIS_URL"
bun run setup --start-deps
bun run setup --no-docker
bun run setup --skip-migrate --skip-generate --skip-checks
bun run setup --help
```

To validate the configuration and connectivity without writing files or running Prisma:

```sh
bun run setup:check
```

## Run the bot and dashboard from source

```sh
bun run dev:bot
```

`bun run dev:bot` starts Bun in watch mode, so the bot restarts when a source file changes. The
dashboard needs a reachable PostgreSQL and Redis plus its own environment file:

```sh
cp apps/dashboard/.env.example apps/dashboard/.env
# set DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET,
# DATABASE_URL, REDIS_URL, RPC_URL=http://127.0.0.1:8091, RPC_INTERNAL_TOKEN
bun run dashboard:dev
```

The redirect URI in the Discord developer portal must match `WEB_BASE_URL` from `apps/dashboard/.env`; both default to `http://localhost:4173`.

A production build of the dashboard:

```sh
bun run dashboard:build
cd apps/dashboard
PORT=4173 ORIGIN=https://lumi.example.com WEB_BASE_URL=https://lumi.example.com NODE_ENV=production bun run start
```

`ORIGIN` tells the Node adapter its public origin. Behind a proxy that sets forwarding headers, set `PROTOCOL_HEADER` and `HOST_HEADER` instead. The dashboard refuses to start in production when neither form is configured.

## Run the bot as a systemd service

Install production dependencies first, then point systemd at the Bun binary and the repository:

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
Environment=NODE_ENV=production
ExecStart=/home/lumi/.bun/bin/bun run src/index.ts
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

The unit assumes PostgreSQL and Redis are local services and that `.env` contains `DATABASE_URL`, `REDIS_URL`, `BOT_TOKEN`, `OWNER_IDS`, and `RPC_INTERNAL_TOKEN`. Run `bun install --production` and `bun run db:generate` in `/home/lumi/Lumi` before the first start, and keep `bun run db:migrate:deploy` in your deploy step.

## Develop and reload add-ons

```sh
bun run addon:create my-addon
bun run addon:validate data/addons/my-addon
bun run addon:validate --all
```

A running bot picks up changes after `/owner reload module:my-addon`. `bun run addon:link <path>` copies the add-on into `data/addons/<name>`; run it again after editing the source. Use `bun run addon:validate --all` to check everything under `data/addons` at once. See [docs/authoring/addon.md](docs/authoring/addon.md) and [docs/authoring/packaging.md](docs/authoring/packaging.md).

---

# Environment reference

Every variable the bot and dashboard read is listed below. Values marked "yes" stop startup when missing; the rest have defaults or degrade a feature. Compose sets most bot values itself, while a source install reads them from the root `.env`.

## Bot environment variables

| Variable                                                                 | Required          | Default                                         | What it does                                                                                                              |
| :----------------------------------------------------------------------- | :---------------- | :---------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                                                               | no                | `development`                                   | `development`, `test`, or `production`. Production makes the secrets below mandatory.                                     |
| `BOT_TOKEN`                                                              | yes               | none                                            | Token used to log in to Discord.                                                                                          |
| `OWNER_IDS`                                                              | no                | empty                                           | Extra bot owners. The Discord application owner is detected automatically. `bun run setup` requires at least one ID.      |
| `DATABASE_URL`                                                           | yes               | none                                            | PostgreSQL connection string.                                                                                             |
| `DATABASE_POOL_SIZE`                                                     | no                | `10`                                            | PostgreSQL pool size, 1 to 200.                                                                                           |
| `REDIS_URL`                                                              | yes in production | `redis://localhost:6379/0` outside production   | Redis connection string.                                                                                                  |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`                             | no                | `localhost`, `6379`, none                       | Fallbacks used by the Redis client only when `REDIS_URL` is empty. `bun run setup` can also build `REDIS_URL` from these. |
| `CACHE_NAMESPACE`                                                        | no                | `lumi`                                          | Prefix for cache keys.                                                                                                    |
| `LOG_LEVEL`                                                              | no                | `info`                                          | `debug`, `info`, `warn`, or `error`.                                                                                      |
| `DEFAULT_PREFIX`                                                         | no                | `,`                                             | Prefix for text commands.                                                                                                 |
| `RPC_HTTP_HOST`                                                          | no                | `127.0.0.1`                                     | Address the dashboard API listens on. A non-loopback address requires `RPC_INTERNAL_TOKEN`.                               |
| `RPC_HTTP_PORT`                                                          | no                | `8091`                                          | Port for the dashboard API.                                                                                               |
| `RPC_INTERNAL_TOKEN`                                                     | yes in production | none                                            | Shared secret for the dashboard API. Outside production it may be omitted when the API binds to loopback.                 |
| `RPC_RATE_LIMIT_MAX`                                                     | no                | `300`                                           | Requests allowed per caller per window.                                                                                   |
| `RPC_RATE_LIMIT_WINDOW`                                                  | no                | `60s`                                           | Rate-limit window. Accepts `ms`, `s`, `m`, or `h`, from 1 second to 1 hour.                                               |
| `METRICS_ENABLED`                                                        | no                | `true`                                          | Set to `false` to disable the metrics server.                                                                             |
| `METRICS_PORT`                                                           | no                | `9090`                                          | Metrics and health port.                                                                                                  |
| `METRICS_HOST`                                                           | no                | `127.0.0.1`                                     | Metrics bind address.                                                                                                     |
| `LEAN_MEMORY`                                                            | no                | `true`                                          | Limits Discord.js caches, runs sweepers, and skips the presence intent. Set to `false` to keep full caches and presences. |
| `SHUTDOWN_TIMEOUT_MS`                                                    | no                | `20s`                                           | Graceful-shutdown budget, 1 second to 25 seconds.                                                                         |
| `TOTAL_SHARDS` / `SHARD_COUNT`                                           | no                | `1`                                             | Total gateway shards.                                                                                                     |
| `SHARDS_PER_CLUSTER`                                                     | no                | `25`                                            | Shards handled by one process when `SHARDS` is unset.                                                                     |
| `SHARDS`                                                                 | no                | none                                            | Explicit shard slice such as `0-1,4`. Overrides the computed slice.                                                       |
| `CLUSTER_ID`                                                             | no                | `0`                                             | Unique number for each replica. Scopes scheduler jobs, locks, and ports.                                                  |
| `CLUSTER_PORT_OFFSET`                                                    | no                | `true`                                          | Adds `CLUSTER_ID` to the RPC and metrics ports when the ID is above 0.                                                    |
| `WEB_BASE_URL`                                                           | no                | none                                            | Public dashboard URL used in verification links.                                                                          |
| `GIT_TOKEN`, `GIT_USERNAME`                                              | no                | none, `x-access-token`                          | Credentials for private add-on repositories.                                                                              |
| `ERROR_WEBHOOK_URL`                                                      | no                | none                                            | Webhook that receives error-store alerts. `LUMI_ERROR_WEBHOOK_URL` is accepted as a fallback.                             |
| `AUDIO_ENGINE`                                                           | no                | `nodelink`                                      | Audio backend: `nodelink` or `lavalink`.                                                                                  |
| `AUTO_START_LOCAL_AUDIO_SERVER`                                          | no                | `false`                                         | Start a local audio server with the bot.                                                                                  |
| `LAVALINK_HOST`, `LAVALINK_PORT`, `LAVALINK_PASSWORD`, `LAVALINK_SECURE` | no                | `127.0.0.1`, `2333`, `youshallnotpass`, `false` | Audio server connection.                                                                                                  |
| `AUDIO_NODES`                                                            | no                | none                                            | Extra audio nodes as `name@host:port:password:secure,...`.                                                                |
| `NODELINK_CLUSTER`                                                       | no                | `false`                                         | Enable NodeLink cluster mode.                                                                                             |
| `CONFESSIONS_PEPPER`                                                     | no                | none                                            | Optional pepper read by the confessions add-on.                                                                           |
| `TEST_DATABASE_URL`                                                      | no                | none                                            | Database used by integration tests. Those tests skip without it.                                                          |

## Dashboard environment variables

These live in `apps/dashboard/.env` for a source install. Compose passes them from the root `.env`.

| Variable                                                 | Required                    | Default                         | What it does                                                                  |
| :------------------------------------------------------- | :-------------------------- | :------------------------------ | :---------------------------------------------------------------------------- |
| `DISCORD_CLIENT_ID`                                      | yes                         | none                            | OAuth2 client ID.                                                             |
| `DISCORD_CLIENT_SECRET`                                  | yes                         | none                            | OAuth2 client secret.                                                         |
| `SESSION_SECRET`                                         | yes, at least 16 characters | none                            | Signs session cookies and derives Redis session keys.                         |
| `DATABASE_URL`                                           | yes                         | none                            | PostgreSQL connection string.                                                 |
| `WEB_BASE_URL`                                           | yes in production           | `http://localhost:4173`         | Public URL; used for CSRF checks, HSTS, and the default redirect URI.         |
| `DISCORD_OAUTH_REDIRECT_URI`                             | no                          | `${WEB_BASE_URL}/auth/callback` | OAuth2 redirect URL. It must match the developer portal exactly.              |
| `RPC_URL`                                                | yes for live data           | none                            | Bot API address, for example `http://127.0.0.1:8091`.                         |
| `RPC_INTERNAL_TOKEN`                                     | yes                         | none                            | Must match the bot.                                                           |
| `REDIS_URL`                                              | one of                      | none                            | Redis connection string.                                                      |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB` | if no `REDIS_URL`           | `localhost`, `6379`, none, `0`  | Redis connection parts.                                                       |
| `SESSION_TTL_SECONDS`                                    | no                          | `604800`                        | Idle session lifetime. Values at or below 60 are replaced by the default.     |
| `SESSION_MAX_AGE_SECONDS`                                | no                          | `2592000`                       | Absolute session lifetime. Values at or below 60 are replaced by the default. |
| `DASHBOARD_INSECURE_COOKIES`                             | no                          | `0`                             | Set to `1` only for plain-HTTP production tests.                              |
| `OWNER_IDS`                                              | no                          | none                            | Bot owner IDs for add-on management and wildcard permits. Must match the bot. |
| `ORIGIN`                                                 | yes in production           | none                            | Public origin for the Node adapter.                                           |
| `PROTOCOL_HEADER`, `HOST_HEADER`                         | alternative to `ORIGIN`     | none                            | Used when a proxy sets the origin headers.                                    |
| `PORT`                                                   | no                          | `3000`                          | Port read by the Node adapter. Compose sets `4173`.                           |
| `NODE_ENV`                                               | no                          | none                            | Enables secure cookies and production checks.                                 |

Compose also reads `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `LUMI_TAG`, `WEB_BASE_URL`, `RPC_INTERNAL_TOKEN`, and the dashboard OAuth values directly from `.env`.

## Health endpoints

| Endpoint                        | What it reports                                                                                                                   |
| :------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------- |
| `http://127.0.0.1:8091/healthz` | Bot and dependencies. `200` when every check passes, `503` otherwise. Check details are returned only to an authenticated caller. |
| `http://127.0.0.1:8091/readyz`  | `200` with `{"ready":true}` once the bot is connected to Discord. `/ready` is an alias.                                           |
| `http://127.0.0.1:9090/healthz` | Metrics server liveness.                                                                                                          |
| `http://127.0.0.1:9090/readyz`  | Metrics server readiness; `503` while draining.                                                                                   |
| `http://127.0.0.1:9090/metrics` | Prometheus metrics.                                                                                                               |
| `http://127.0.0.1:4173/healthz` | Dashboard, plus its Redis and PostgreSQL connections.                                                                             |

The metrics server binds to `METRICS_HOST` (`127.0.0.1` by default). Change it only if something else needs to scrape the metrics from another host.

---

# Troubleshooting

| Message                                                                       | What it means                                                                                   | Fix                                                                                                                                                                                      |
| :---------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `required variable POSTGRES_PASSWORD is missing a value`                      | A required value in `.env` is empty.                                                            | Fill in the named variable. The same applies to `REDIS_PASSWORD`, `RPC_INTERNAL_TOKEN`, `WEB_BASE_URL`, `BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `SESSION_SECRET`. |
| `dependency failed to start: container lumi-migrate exited (1)`               | Migrations failed, so the bot did not start.                                                    | Run `docker compose logs migrate` to see the database error.                                                                                                                             |
| `Error: P1001: Can't reach database server at postgres:5432`                  | PostgreSQL is not running, or the password does not match.                                      | Check `docker compose ps postgres` and `docker compose logs postgres`.                                                                                                                   |
| `Error: connect ECONNREFUSED 127.0.0.1:6379`                                  | Redis is not running.                                                                           | Start it with `docker compose up -d redis`.                                                                                                                                              |
| `Error: connect ECONNREFUSED 127.0.0.1:5432`                                  | PostgreSQL is not running.                                                                      | Start it and check `pg_isready`.                                                                                                                                                         |
| `DATABASE_URL is not set.`                                                    | The bot or Prisma has no database connection string.                                            | Set `DATABASE_URL` in `.env`.                                                                                                                                                            |
| `Bun version 1.2.0 is below minimum required 1.4.4.`                          | Bun is too old.                                                                                 | Upgrade Bun, or use `nix develop`.                                                                                                                                                       |
| `Bot token still contains a placeholder value.`                               | `.env` still has a sample token.                                                                | Paste the real token.                                                                                                                                                                    |
| `An invalid token was provided.`                                              | `BOT_TOKEN` is wrong, empty, or has `Bot ` in front.                                            | Paste the token exactly as Discord shows it.                                                                                                                                             |
| Gateway close code `4004`                                                     | Discord rejected the token.                                                                     | Reset the token in the developer portal and update `.env`.                                                                                                                               |
| `Used disallowed intents`                                                     | A privileged intent is off.                                                                     | Enable Server Members and Message Content; enable Presence only when `LEAN_MEMORY=false`.                                                                                                |
| `address already in use 127.0.0.1:8091`                                       | Another process is using the dashboard API port.                                                | Stop it or change `RPC_HTTP_PORT`.                                                                                                                                                       |
| `RPC_INTERNAL_TOKEN is required when RPC_HTTP_HOST is not a loopback address` | The API is exposed without a secret.                                                            | Set `RPC_INTERNAL_TOKEN`, or bind to `127.0.0.1`.                                                                                                                                        |
| `HTTP 429` with `{"error":"rate_limited"}`                                    | One caller exceeded `RPC_RATE_LIMIT_MAX` in `RPC_RATE_LIMIT_WINDOW`.                            | Raise the limits if the traffic is legitimate, or find the caller repeating requests.                                                                                                    |
| `Failed to load 1 module(s)`                                                  | A module failed validation or could not start.                                                  | The message names the module and the reason. Fix or remove it.                                                                                                                           |
| `Add-on "x" failed validation`                                                | An installed add-on failed the loader checks.                                                   | Run `bun run addon:validate data/addons/x` and fix the reported issues.                                                                                                                  |
| `Missing required environment variable SESSION_SECRET`                        | The dashboard environment is incomplete.                                                        | Copy `apps/dashboard/.env.example` and fill in every required value.                                                                                                                     |
| `SESSION_SECRET must be at least 16 characters.`                              | The session secret is too short.                                                                | Generate a longer value.                                                                                                                                                                 |
| `The dashboard cannot determine its public origin.`                           | Production mode without an origin.                                                              | Set `ORIGIN`, or both `PROTOCOL_HEADER` and `HOST_HEADER`.                                                                                                                               |
| `Invalid OAuth2 redirect_uri`                                                 | The redirect URL does not match the developer portal.                                           | Make them identical, including scheme and port.                                                                                                                                          |
| Dashboard is empty or shows no servers                                        | The dashboard cannot reach the bot, or your Discord account lacks Manage Server on that server. | Check `RPC_URL`, `RPC_INTERNAL_TOKEN`, and `curl http://127.0.0.1:8091/readyz`.                                                                                                          |
