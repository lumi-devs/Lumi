# Lumi

![Lumi](assets/banner.png)

A self-hosted Discord bot for moderation, server security, tickets, role automation, and community
features. Runs with Docker Compose, includes a web dashboard, and stores everything in your own
database.

[![CI](https://github.com/lumi-devs/Lumi/actions/workflows/ci.yml/badge.svg?branch=v2/develop)](https://github.com/lumi-devs/Lumi/actions/workflows/ci.yml)
[![Bun](https://img.shields.io/badge/bun-%3E%3D1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![Image](https://img.shields.io/badge/image-ghcr.io%2Flumi--devs%2Flumi--bot-2496ED?logo=docker&logoColor=white)](https://github.com/lumi-devs/Lumi/pkgs/container/lumi-bot)

## Quick start

1. Copy the example environment file:

   ```sh
   git clone https://github.com/lumi-devs/Lumi.git && cd Lumi
   cp .env.example .env
   ```

2. Fill in the required values: `BOT_TOKEN`, `OWNER_IDS`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`,
   `RPC_INTERNAL_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_CLIENT_SECRET`.

3. Start everything:

   ```sh
   docker compose up -d
   docker compose logs -f bot
   ```

Database setup runs automatically on start. The full walkthrough, the invite URL, and dashboard
login setup are in [SETUP.md](SETUP.md).

## What it does

| Area | Includes |
| :--- | :--- |
| Moderation and security | Cases with durations and reasons, ban, kick, timeout, warn and note, purge, quarantine, anti-nuke, automod rules, join gate, web verification, panic mode, server backups and restore. |
| Community | Ticket threads with transcripts, leveling, economy, stats, temporary voice channels, role menus, autorole and voice roles, reminders, AFK. |
| Operations | Numbered permit chains instead of a role ladder, per-server module toggles, git-backed add-ons with version pinning and auto-update, a web dashboard, health checks, and sharding. |

Every feature can be turned on or off per server. Turning a feature off removes its commands,
messages, buttons, and settings for that server.

## Requirements

- A Discord application and bot token
- Docker with Compose
- About 1 GB of memory for the bot, database, cache, and dashboard together

The Compose file starts the bot, the dashboard, PostgreSQL, and Redis, and keeps their data in
volumes. The dashboard is optional; the bot works without it.

## Documentation

- [SETUP.md](SETUP.md): installation, every setting, upgrades, backups, and troubleshooting.
- [docs/authoring/module.md](docs/authoring/module.md): write a built-in module.
- [docs/authoring/addon.md](docs/authoring/addon.md): write an add-on.
- [docs/authoring/packaging.md](docs/authoring/packaging.md): install, update, pin, and share add-ons.
- [docs/README.md](docs/README.md): documentation index.

## For contributors

```sh
bun install
bun run typecheck
bun run test
bun run lint
```

Internal contracts and architecture notes live in [AGENTS.md](AGENTS.md). Until the first stable
release, database schema and configuration keys can change between commits.

Built with [Bun](https://bun.sh), [discord.js](https://discord.js.org), [Prisma](https://www.prisma.io),
and [SvelteKit](https://svelte.dev/docs/kit).
