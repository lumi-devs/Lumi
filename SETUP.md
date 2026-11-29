# Lumi v2 Setup

Lumi is a single-process Discord bot (gateway + RPC + scheduler) on **Bun 1.4.4+**, **PostgreSQL 18+**, and **Redis 8+**.

## Prerequisites

1. **Discord Bot Application** in the [Developer Portal](https://discord.com/developers/applications):
   - Copy the **Bot Token**
   - Enable privileged intents: **Server Members**, **Message Content**, **Presence**
   - OAuth2 → URL Generator → scopes: `bot`, `applications.commands`
2. **Docker Compose**, or **PostgreSQL 18+** and **Redis 8+**

---

## 3-Step Install: Docker (Recommended)

### Prebuilt Image

1. **Create `.env` from the template:**
   ```bash
   cp .env.example .env
   # Required for bot: BOT_TOKEN, OWNER_IDS, POSTGRES_PASSWORD, REDIS_PASSWORD, RPC_INTERNAL_TOKEN
   # Required for dashboard: DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET
   ```
2. **Pull images:**
   ```bash
   docker compose pull
   ```
3. **Start the stack** (the `migrate` service runs automatically before `bot` starts):
   ```bash
   docker compose up -d bot        # bot + postgres + redis
   # or: docker compose up -d      # full stack including dashboard
   docker logs -f lumi-bot
   ```

Set `LUMI_TAG` in `.env` to a release tag in production (`latest` tracks the newest stable release).

### Build from Source with Docker

1. **Generate `.env` and start Postgres/Redis:**
   ```bash
   bun install
   bun run setup --start-deps
   ```
2. **Build and start the bot:**
   ```bash
   docker compose up -d --build bot
   ```
3. **Follow logs:**
   ```bash
   docker logs -f lumi-bot
   ```

> **Note:** The bot container never runs migrations itself. After pulling a new image, `docker compose up -d` will re-run the `migrate` service automatically, or you can run `docker compose run --rm migrate` manually.

---

## 3-Step Install: Source / Nix

1. **Clone, enter the dev shell, and install dependencies:**
   ```bash
   git clone https://github.com/lumi-devs/Lumi.git
   cd Lumi
   nix develop        # or install Bun >= 1.4.4 directly
   bun install
   ```
2. **Run guided setup:**
   ```bash
   bun run setup
   ```
3. **Start the bot:**
   ```bash
   bun run dev:bot
   ```

### What `bun run setup` does

`bun run setup` is idempotent and safe to re-run:

- Creates `.env` or updates only managed keys (preserving comments and custom keys), written with mode `0600`
- Prompts for `BOT_TOKEN` and `OWNER_IDS` (hiding the token)
- Generates `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, and `RPC_INTERNAL_TOKEN` when using Docker Compose
- Checks PostgreSQL and Redis connectivity (and offers to start Docker Compose dependencies if unreachable)
- Runs `prisma generate` and `prisma migrate deploy`

Useful flags:

```bash
bun run setup:check                # validate config & connectivity without writing files
bun run setup --no-docker          # use an existing external Postgres & Redis
bun run setup --yes --token "$BOT_TOKEN" --owners "$OWNER_IDS" \
  --database-url "$DATABASE_URL" --redis-url "$REDIS_URL"
bun run setup --help               # all options (--skip-migrate, --skip-generate, --skip-checks, --start-deps)
```

---

## Platform Guides

### Ubuntu / Debian

```bash
curl -fsSL https://bun.sh/install | bash
sudo apt install -y postgresql-18 redis-server libpq-dev build-essential \
  python3 pkg-config libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev \
  librsvg2-dev libpixman-1-dev

sudo -u postgres psql <<'SQL'
CREATE USER lumi WITH PASSWORD 'lumi';
CREATE DATABASE lumi OWNER lumi;
GRANT ALL PRIVILEGES ON DATABASE lumi TO lumi;
SQL

git clone https://github.com/lumi-devs/Lumi.git
cd Lumi
bun install
bun run setup --no-docker
bun run dev:bot
```

<details>
<summary>Systemd unit example</summary>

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

</details>

### Arch Linux

```bash
yay -S bun
sudo pacman -S postgresql redis cairo pango libjpeg-turbo giflib librsvg pixman
sudo -u postgres initdb -D /var/lib/postgres/data
sudo systemctl enable --now postgresql redis
# Create lumi user/database in postgres, then clone and run `bun install && bun run setup --no-docker`
```

### Windows

Use **WSL2 + Docker** (follow the Docker steps above). Native Windows Redis is not production-ready.

---

## Environment Variables

Minimum local configuration:

```env
BOT_TOKEN=your_bot_token
OWNER_IDS=123456789012345678
DATABASE_URL="postgresql://lumi:lumi@127.0.0.1:5432/lumi"
REDIS_URL="redis://localhost:6379/0"
```

Docker Compose additionally reads `POSTGRES_PASSWORD`, `REDIS_PASSWORD` (keep in sync with `REDIS_URL`), `RPC_INTERNAL_TOKEN`, and `WEB_BASE_URL` (default `http://localhost:4173`). See `.env.example` for all optional keys.

---

## Add-ons & Audio (Optional)

### Add-ons

Manage third-party or local addons under `data/addons/`:

```bash
bun run addon:create <name>    # scaffold a new addon
bun run addon:link <path>      # link a local addon into data/addons/
bun run addon:unlink <name>    # unlink an addon
bun run addon:validate <path>  # validate manifest.json and static security rules
```

### Music & Audio

Audio is disabled by default (`LUMI_MUSIC_ENABLED=false`). To enable it, set in `.env`:

```env
LUMI_MUSIC_ENABLED=true
AUDIO_ENGINE=nodelink                # "nodelink" (default) or "lavalink"
AUTO_START_LOCAL_AUDIO_SERVER=true   # auto-downloads and manages a local audio node
```

For external nodes, set `AUTO_START_LOCAL_AUDIO_SERVER=false` and configure `LAVALINK_HOST` / `LAVALINK_PORT` / `LAVALINK_PASSWORD` / `LAVALINK_SECURE` or `AUDIO_NODES`.

---

## Web Dashboard (Optional)

The SvelteKit dashboard in `apps/dashboard` shares the bot's PostgreSQL and Redis instances and needs a Discord OAuth2 application plus `BOT_TOKEN`.

```bash
bun install
bun run db:generate
cp apps/dashboard/.env.example apps/dashboard/.env
# Fill in DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET, BOT_TOKEN,
# DATABASE_URL, and REDIS_URL; add ${WEB_BASE_URL}/auth/callback in Discord Developer Portal.

bun run dashboard:dev      # http://localhost:4173
bun run dashboard:build    # production build in apps/dashboard/build
bun run dashboard:typecheck
```

If web verification is enabled, the bot needs **Manage Roles** and a role above the verified/pending roles. See [agents/architecture/dashboard.md](agents/architecture/dashboard.md) for routes and session details.

---

## Verify

```bash
docker logs lumi-bot | grep "Lumi v2 is ready"
curl -fsS http://localhost:8091/healthz
curl -fsS http://localhost:9090/metrics | head
```

Slash commands appear in your guild after inviting the bot with the `bot` and `applications.commands` scopes.
