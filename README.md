# Lumi

![Lumi](assets/banner.png)

Lumi is a self-hosted Discord bot for moderation, server security, tickets, custom commands, and community features. It runs as a single Bun process backed by PostgreSQL and Redis, with an optional SvelteKit web dashboard in `apps/dashboard`.

> `v2/develop` is under active development. Schema and config keys may change between commits.

## Features

- **Moderation:** Cases, bans, kicks, timeouts, warnings, notes, purge, channel locks, quarantine, and voice moderation.
- **Permits:** Numbered permits with schedules, conditions, role/channel bindings, and optional manager bypass rules.
- **Security:** Anti-nuke, automod, join gate, verification, panic mode, backups, and auto-recovery.
- **Community:** Leveling, economy, stats, temp voice, AFK, nicknames, and quote images.
- **Custom Commands:** Triggers, key-value storage, and cron/interval schedules.
- **Tickets:** Thread-based tickets with categories, staff roles, claims, priorities, feedback, and HTML transcripts.
- **Role Automation:** Role menus, autorole, voice roles, and resumable bulk role jobs.
- **Web Dashboard:** Guild config, permits, cases, security, stats, and web verification.

## Requirements

- **Docker Compose**, or **Bun 1.4.4+** with **PostgreSQL 18+** and **Redis 8+**
- A **Discord application** in the [Developer Portal](https://discord.com/developers/applications) with **Server Members**, **Message Content**, and **Presence** privileged intents enabled

## Quickstart

### Option A: Docker (Prebuilt Images)

`docker compose pull` downloads prebuilt `ghcr.io/lumi-devs/lumi-bot` and `ghcr.io/lumi-devs/lumi-dashboard` images from GHCR — no local build needed.

1. **Create `.env`:**
   ```sh
   cp .env.example .env
   # Set BOT_TOKEN, POSTGRES_PASSWORD, REDIS_PASSWORD, RPC_INTERNAL_TOKEN
   # OWNER_IDS is optional: the Discord application owner(s) are auto-detected at startup
   # Also set DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET if using the dashboard
   ```
2. **Pull the prebuilt images:**
   ```sh
   docker compose pull
   ```
3. **Start Lumi** (`migrate` runs automatically before `bot` starts):
   ```sh
   docker compose up -d bot        # bot + postgres + redis
   # or: docker compose up -d      # full stack including dashboard
   ```

Pin `LUMI_TAG` to a release tag in production. `v2/develop` pushes publish `v2-develop` and commit tags; stable releases publish version tags and update `latest`.

### Option B: From Source / Nix

1. **Enter the dev shell and install dependencies:**
   ```sh
   nix develop        # or install Bun >= 1.4.4
   bun install
   ```
2. **Run setup** (writes `.env`, checks/starts Postgres & Redis, generates Prisma client, runs migrations):
   ```sh
   bun run setup
   ```
3. **Start the bot:**
   ```sh
   bun run dev:bot
   ```

See [SETUP.md](SETUP.md) for Ubuntu/Debian, Arch, and WSL2 instructions, non-interactive CI flags, and systemd unit examples.

## Web Dashboard (Optional)

The dashboard in `apps/dashboard` shares the bot's PostgreSQL and Redis instances and requires a Discord OAuth2 application plus the bot RPC settings.

```sh
bun install
bun run db:generate
cp apps/dashboard/.env.example apps/dashboard/.env
# Fill in DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET, BOT_TOKEN, DATABASE_URL, REDIS_URL
bun run dashboard:dev
```

Use `bun run dashboard:build` for production builds. Keep the dashboard and bot on the same release tag.

## Add-ons

Lumi loads third-party addons from `data/addons/` (direct child directories only; symlinks are skipped in production):

```sh
bun run addon:create <name>   # scaffold a new addon
bun run addon:link <path>     # link a local addon into data/addons/ (dev only)
bun run addon:validate <path> # validate manifest.json and static security rules
```

## Music & Audio (Optional)

Audio is off by default (`LUMI_MUSIC_ENABLED=false`). To turn it on in `.env`:

- `LUMI_MUSIC_ENABLED=true` — Loads the audio module.
- `AUDIO_ENGINE=nodelink` — Audio backend (`nodelink` by default, or `lavalink`).
- `AUTO_START_LOCAL_AUDIO_SERVER=false` — Set to `true` to auto-download, start, and stop a local NodeLink (runs under Node.js 24+) or Lavalink process.
- `LAVALINK_HOST` / `LAVALINK_PORT` / `LAVALINK_PASSWORD` / `LAVALINK_SECURE` — Primary node settings (defaults: `127.0.0.1`, `2333`, `youshallnotpass`, `false`).
- `AUDIO_NODES` — Optional comma-separated external nodes (`name@host:port:password:secure`) for load balancing and failover.
- `NODELINK_CLUSTER=false` — Enables NodeLink multi-worker clustering when `AUDIO_ENGINE=nodelink`.

## Development

```sh
bun run typecheck
bun run dashboard:typecheck
bun run test
bun run build
bun run dashboard:build
bun run lint
bun run format:check
```

## Documentation

- [SETUP.md](SETUP.md) — Installation, OS guides, and environment variables.
- [docs/README.md](docs/README.md) — Documentation index.
- [docs/architecture/overview.md](docs/architecture/overview.md) — Architecture, caching, module DAG, and RPC boundaries.
- [docs/architecture/reference-bots-map.md](docs/architecture/reference-bots-map.md) — Structural map of YAGPDB, CorwinDev/Discord-Bot, and Red-DiscordBot patterns.
- [AGENTS.md](AGENTS.md) and [agents/00-index.md](agents/00-index.md) — Contributor contracts and internal specs.
