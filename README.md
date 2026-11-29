# Lumi

![Lumi](assets/banner.png)

Lumi is a self-hosted Discord bot for moderation, community features, and
server security. It runs as a single Bun process backed by PostgreSQL and Redis,
with an optional SvelteKit web dashboard in `apps/dashboard`.

> **Note:** The `v2/develop` branch is in active development. Expect schema and
> configuration changes between releases.

## Features

- **Moderation:** Cases, bans, kicks, timeouts, warnings, notes, purge, channel
  locks, quarantine, and voice moderation.
- **Permits:** Numbered permits with schedules, conditions, role/channel
  assignments, and optional manager bypass rules.
- **Security:** Anti-nuke, automod, join gate, verification, panic mode,
  backups, and auto-recovery.
- **Community:** Leveling, economy, stats, temp voice, AFK, nicknames, and quote
  images.
- **Custom Commands:** Triggers, key-value storage, and cron/interval schedules.
- **Tickets:** Thread-based tickets with categories, staff roles, claims,
  priorities, feedback, and HTML transcripts.
- **Role Automation:** Role menus, autorole, voice roles, and resumable bulk
  role jobs.
- **Web Dashboard:** Guild configuration, permits, cases, security, stats, and
  web verification.

## Requirements

- **Docker Compose**, or **Bun 1.4.4+** with **PostgreSQL 18+** and **Redis 8+**
- A **Discord application** in the [Developer Portal](https://discord.com/developers/applications) with **Server Members**, **Message Content**, and **Presence** privileged intents enabled

## Quickstart (3 Steps)

### Option A: Docker (Recommended)

The container image is published to `ghcr.io/lumi-devs/lumi`.

1. **Configure `.env`:**
   ```sh
   cp .env.example .env
   # Set BOT_TOKEN, OWNER_IDS, POSTGRES_PASSWORD, REDIS_PASSWORD, RPC_INTERNAL_TOKEN
   # (and DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET if running the dashboard)
   ```
2. **Pull images:**
   ```sh
   docker compose pull
   ```
3. **Start Lumi** (migrations run automatically before the bot starts):
   ```sh
   docker compose up -d bot        # bot + postgres + redis
   # or: docker compose up -d      # full stack including dashboard
   ```

Pin `LUMI_TAG` to a release tag in production. Pushes to `v2/develop` publish
`v2-develop` and commit tags; stable releases publish version tags and update
`latest`.

### Option B: From Source / Nix

1. **Enter the dev shell and install dependencies:**
   ```sh
   nix develop        # or ensure Bun >= 1.4.4 is installed
   bun install
   ```
2. **Run the interactive setup** (writes `.env`, checks/starts Postgres & Redis, generates Prisma client, runs migrations):
   ```sh
   bun run setup
   ```
3. **Start the bot:**
   ```sh
   bun run dev:bot
   ```

See [SETUP.md](SETUP.md) for manual OS installs (Ubuntu/Debian, Arch, WSL2),
non-interactive CI flags, and systemd unit examples.

## Web Dashboard (Optional)

The dashboard in `apps/dashboard` shares the bot's PostgreSQL and Redis
instances and requires a Discord OAuth2 application plus the bot RPC settings.

```sh
bun install
bun run db:generate
cp apps/dashboard/.env.example apps/dashboard/.env
# Fill in DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET, BOT_TOKEN, DATABASE_URL, REDIS_URL
bun run dashboard:dev
```

Use `bun run dashboard:build` for production builds. Keep the dashboard and bot
on the same release tag.

## Add-ons

Lumi supports sandboxed third-party addons in `data/addons/`:

```sh
bun run addon:create <name>   # scaffold a new addon
bun run addon:link <path>     # link a local addon into data/addons/
bun run addon:validate <path> # validate manifest.json and static security rules
```

## Music & Audio (Optional)

Music & audio is disabled by default (`LUMI_MUSIC_ENABLED=false`). Enable it in
`.env`:

- `LUMI_MUSIC_ENABLED=true` — Enables the audio module.
- `AUDIO_ENGINE=nodelink` — Audio backend (`nodelink` by default, or `lavalink`).
- `AUTO_START_LOCAL_AUDIO_SERVER=false` — When `true`, automatically downloads,
  starts, and stops a local NodeLink or Lavalink process on boot/unload.
- `LAVALINK_HOST` / `LAVALINK_PORT` / `LAVALINK_PASSWORD` / `LAVALINK_SECURE` —
  Primary node connection settings (defaults: `127.0.0.1`, `2333`,
  `youshallnotpass`, `false`).
- `AUDIO_NODES` — Optional comma-separated external nodes
  (`name@host:port:password:secure`) for load balancing and failover.
- `NODELINK_CLUSTER=false` — Enables NodeLink multi-worker clustering when
  `AUDIO_ENGINE=nodelink`.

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

- [SETUP.md](SETUP.md) — Detailed installation, OS guides, and environment reference.
- [docs/README.md](docs/README.md) — Master documentation index (architecture, deployment, module authoring, addon security, permits & RPC, version guarantees).
- [docs/architecture/overview.md](docs/architecture/overview.md) — System architecture, 3-tier caching, module DAG runtime, and dashboard/RPC boundaries.
- [docs/architecture/reference-bots-map.md](docs/architecture/reference-bots-map.md) — Architectural map of YAGPDB, CorwinDev/Discord-Bot, and Red-DiscordBot patterns.
- [AGENTS.md](AGENTS.md) and [agents/00-index.md](agents/00-index.md) — Internal contracts and operating spec for contributors and AI agents.
