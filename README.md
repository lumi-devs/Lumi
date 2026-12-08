# Lumi

![Lumi](assets/banner.png)

A self-hosted Discord bot for moderation, server security, tickets, role automation, and community
features. It runs as one Bun process per replica over PostgreSQL and Redis, with an optional
SvelteKit dashboard.

[![CI](https://github.com/lumi-devs/Lumi/actions/workflows/ci.yml/badge.svg?branch=v2/develop)](https://github.com/lumi-devs/Lumi/actions/workflows/ci.yml)
[![Bun](https://img.shields.io/badge/bun-%3E%3D1.4.4-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![Image](https://img.shields.io/badge/image-ghcr.io%2Flumi--devs%2Flumi--bot-2496ED?logo=docker&logoColor=white)](https://github.com/lumi-devs/Lumi/pkgs/container/lumi-bot)

## Quick start (Docker)

Set `BOT_TOKEN`, `OWNER_IDS`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `RPC_INTERNAL_TOKEN`,
`DISCORD_CLIENT_ID`, and `DISCORD_CLIENT_SECRET` in `.env`, then:

```sh
git clone https://github.com/lumi-devs/Lumi.git && cd Lumi
cp .env.example .env
docker compose pull
docker compose up -d
docker compose logs -f bot
```

Migrations run automatically: the one-shot `migrate` service must exit `0` before `bot` starts.
Full walkthrough, invite URL, and dashboard OAuth: [SETUP.md](SETUP.md).

## What it does

| Area | Includes |
| :--- | :--- |
| Moderation & security | Cases with durations and reasons, ban/kick/timeout/warn/note, purge, quarantine, anti-nuke, automod rules, join gate, web verification, panic mode, guild backups and restore. |
| Community | Thread-based tickets with transcripts, leveling, economy, stats cards, temporary voice channels, role menus, autorole and voice roles, reminders, AFK. |
| Operations | Numbered permit chains instead of a role ladder, per-guild module toggles, git-backed add-ons with commit pinning and auto-update, a SvelteKit dashboard, health and Prometheus probes, sharding. |

Every feature is a toggleable module. `GuildModule` is the only enablement source of truth; disabling
a module removes its commands, listeners, components, and routes for that guild.

## Architecture

```text
Bun process (src/)
├── Discord gateway, slash and prefix dispatch, command guards
├── Module host: discover manifest.json → validate → topological load → attach
├── Internal HTTP RPC :8091 (bearer token) for the dashboard
└── Health probes and Prometheus metrics :9090
PostgreSQL (Prisma)   guild settings, module data, permits, cases, tickets
Redis                 L2 cache, exact-key pub/sub invalidation, locks, scheduler, sessions
packages/*            cache, db, module-kit, module-runtime, downloader, permits, scheduler, ui, observability
modules/*             first-party features; data/addons/* third-party, staged and atomically swapped
apps/dashboard        SvelteKit SSR over the same PostgreSQL and Redis, plus the bot RPC
```

`src/index.ts` is the composition root; `src/core/services.ts` builds the infrastructure tree;
`servicesForModule()` is the single projection from `BotServices` to `ModuleServices`.

## Documentation

- [SETUP.md](SETUP.md): Docker quick start, every environment variable, day-2 operations, and failures.
- [docs/authoring/module.md](docs/authoring/module.md): write a first-party module.
- [docs/authoring/addon.md](docs/authoring/addon.md): write a third-party add-on.
- [docs/authoring/packaging.md](docs/authoring/packaging.md): install, update, pin, and distribute add-ons.
- [docs/README.md](docs/README.md): documentation index.
- [AGENTS.md](AGENTS.md) and [agents/00-index.md](agents/00-index.md): contributor contracts and internal specs.

## Development

```sh
bun install
bun run typecheck
bun run test
bun run lint
```

Until the first stable release, schema and config keys can change between commits.

Built with [Bun](https://bun.sh), [discord.js](https://discord.js.org), [Prisma](https://www.prisma.io),
and [SvelteKit](https://svelte.dev/docs/kit).
