# Lumi v2 Setup

Lumi runs as a single Bun process (gateway + HTTP RPC + scheduler) on **Bun 1.4.4+**, **PostgreSQL 18+**, and **Redis 8+**.

## Prerequisites

1. **Discord Bot Application** in the [Developer Portal](https://discord.com/developers/applications):
   - Copy the **Bot Token**.
   - Enable privileged intents: **Server Members**, **Message Content**, **Presence**.
   - Under **OAuth2 → URL Generator**, select `bot` and `applications.commands`.
2. **Docker Compose**, or **PostgreSQL 18+** and **Redis 8+**.

---

## Docker (Recommended)

### Prebuilt Images

`docker compose pull` fetches the prebuilt `ghcr.io/lumi-devs/lumi` and `ghcr.io/lumi-devs/lumi-dashboard` images from GHCR. No local build is needed.

1. **Create `.env`:**
   ```bash
   cp .env.example .env
   # Bot: BOT_TOKEN, POSTGRES_PASSWORD, REDIS_PASSWORD, RPC_INTERNAL_TOKEN (OWNER_IDS optional; app owner is auto-detected)
   # Dashboard: DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET
   ```
2. **Pull the prebuilt images:**
   ```bash
   docker compose pull
   ```
3. **Start the stack** (`migrate` runs automatically before `bot` starts):
   ```bash
   docker compose up -d bot        # bot + postgres + redis
   # or: docker compose up -d      # full stack including dashboard
   docker logs -f lumi-bot
   ```

Set `LUMI_TAG` in `.env` to a release tag in production (`latest` tracks the newest stable release).

### Build Locally with Docker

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

> The `bot` container does not run migrations itself. `docker compose up -d` re-runs the `migrate` service automatically, or you can run `docker compose run --rm migrate`.

---

## Source / Nix

1. **Clone, enter the dev shell, and install dependencies:**
   ```bash
   git clone https://github.com/lumi-devs/Lumi.git
   cd Lumi
   nix develop        # or install Bun >= 1.4.4 directly
   bun install
   ```
2. **Run setup:**
   ```bash
   bun run setup
   ```
3. **Start the bot:**
   ```bash
   bun run dev:bot
   ```

### What `bun run setup` does

`bun run setup` is safe to re-run:

- Creates `.env` or updates managed keys only (preserving comments and custom keys), with mode `0600`.
- Prompts for `BOT_TOKEN` (masked) and `OWNER_IDS`.
- Generates `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, and `RPC_INTERNAL_TOKEN` when using Docker Compose.
- Checks PostgreSQL and Redis connectivity and offers to start Docker Compose dependencies if unreachable.
- Runs `prisma generate` and `prisma migrate deploy`.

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
# Create the lumi user/database in postgres, then clone and run `bun install && bun run setup --no-docker`
```

### Windows

Use **WSL2 + Docker** and follow the Docker instructions above. Native Windows Redis is unsupported.

---

## Environment Variables

Minimum local config:

```env
BOT_TOKEN=your_bot_token
OWNER_IDS=123456789012345678
DATABASE_URL="postgresql://lumi:lumi@127.0.0.1:5432/lumi"
REDIS_URL="redis://localhost:6379/0"
```

Docker Compose also reads `POSTGRES_PASSWORD`, `REDIS_PASSWORD` (keep in sync with `REDIS_URL`), `RPC_INTERNAL_TOKEN`, and `WEB_BASE_URL` (default `http://localhost:4173`). See `.env.example` for all optional keys.

---

## Add-ons & Audio (Optional)

### Add-ons

Manage addons in `data/addons/` (in production, copy addon directories into `data/addons/` rather than symlinking, as the loader skips symlinks):

```bash
bun run addon:create <name>    # scaffold a new addon
bun run addon:link <path>      # link a local addon into data/addons/ (dev only)
bun run addon:unlink <name>    # unlink an addon
bun run addon:validate <path>  # validate manifest.json and static security rules
```

### Music & Audio

Audio is off by default (`LUMI_MUSIC_ENABLED=false`). Enable it in `.env`:

```env
LUMI_MUSIC_ENABLED=true
AUDIO_ENGINE=nodelink                # "nodelink" (default) or "lavalink"
AUTO_START_LOCAL_AUDIO_SERVER=true   # auto-downloads and manages a local audio node
```

For external nodes, set `AUTO_START_LOCAL_AUDIO_SERVER=false` and configure `LAVALINK_HOST` / `LAVALINK_PORT` / `LAVALINK_PASSWORD` / `LAVALINK_SECURE` or `AUDIO_NODES`.

---

## Web Dashboard (Optional)

The SvelteKit dashboard in `apps/dashboard` shares PostgreSQL and Redis with the bot and needs a Discord OAuth2 application plus `BOT_TOKEN`.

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

If web verification is enabled, the bot needs **Manage Roles** and a role higher than the verified and pending roles. See [agents/architecture/dashboard.md](agents/architecture/dashboard.md) for routes and session details.

---

## Verify

```bash
docker logs lumi-bot | grep "Lumi v2 is ready"
curl -fsS http://localhost:8091/healthz
curl -fsS http://localhost:9090/metrics | head
```

Slash commands appear in your server after inviting the bot with `bot` and `applications.commands`.
