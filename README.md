<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Lumi: a self-hosted Discord bot with 26 toggleable modules for moderation, security, community, roles, logging, and utility">
</p>

<p align="center">
  <a href="https://github.com/lumi-devs/Lumi/actions/workflows/ci.yml"><img src="https://github.com/lumi-devs/Lumi/actions/workflows/ci.yml/badge.svg?branch=v2/develop" alt="CI status on v2/develop"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/bun-%3E%3D1.4.4-000000?logo=bun&amp;logoColor=white" alt="Bun 1.4.4 or newer"></a>
  <a href="tsconfig.json"><img src="https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript 6"></a>
  <a href="https://github.com/lumi-devs/Lumi/pkgs/container/lumi-bot"><img src="https://img.shields.io/badge/image-ghcr.io%2Flumi--devs%2Flumi--bot-2496ED?logo=docker&amp;logoColor=white" alt="Container image on GHCR"></a>
</p>

Lumi is a self-hosted Discord bot for moderation, security, tickets, role automation, and community features. The bot runs on Bun with PostgreSQL and Redis, and the optional dashboard is SvelteKit. Member data stays in the database you control.

> [!IMPORTANT]
> **Lumi v2 is not stable yet.** The rewrite lives on `v2/develop`, and the newest tag is on the [releases page](https://github.com/lumi-devs/Lumi/releases). Database schema or config keys can change between commits, so treat it as pre-1.0 software.

## What you get

26 first-party modules ship in the repository. Every one is toggled per server from `/lumi` or the dashboard; turning one off hides its commands and stops its listeners for that server.

| Area                                 | Modules                                                                               |
| :----------------------------------- | :------------------------------------------------------------------------------------ |
| [Community (6)](modules/community)   | Music & Audio · Economy · Leveling · Quotes · Server Stats · Tickets                  |
| [Logging (1)](modules/logging)       | Logging                                                                               |
| [Moderation (1)](modules/moderation) | Moderation                                                                            |
| [Role menus (1)](modules/role-menus) | Role Menus                                                                            |
| [Roles (4)](modules/roles)           | Autorole · Bulk Role · Sticky Roles · Voice Roles                                     |
| [Security (7)](modules/security)     | Anti-Nuke · Automod · Auto Recovery · Backups · Join Gate · Panic Mode · Verification |
| [Utility (6)](modules/utility)       | AFK · Info Commands · Nicknames · Reminders · Snipe · Temporary Voice                 |

The seven Security modules start disabled. Enable them after you set up the roles and log channels they use.

Moderation stores cases with a duration, reason, and an optional appeal thread. Tickets are private threads with claims, priorities, notes, tags, transcripts, and feedback. Automod scores messages with heat and 13 filters. Each `manifest.json` lists the module's category, config keys, dependencies, and defaults; the directories above are the source of truth.

Music & Audio needs a reachable NodeLink or Lavalink v4 node to play. Set the `AUDIO_*` values in `.env` for your node.

## How it is put together

- **Modules own the features.** A module is a directory with a `manifest.json` and an entry file. The loader reads the manifest, checks version bounds, dependencies, and conflicts, then mounts commands, listeners, cron tasks, and RPC routes. Always-on behavior lives in `src/`; everything under `modules/` can be turned off.
- **PostgreSQL decides what runs.** `GuildModule` is the only enablement record. Module config never stores a second `enabled` flag, so there is no state to drift.
- **Permissions are numbered permits.** A command declares a node such as `mod.ban`. The chain checks the user, then the channel, then roles, and the first non-pass verdict decides. `/permit` creates and explains permits; `*` and the security whitelist scopes are bot-owner only. See [Permits and RPC](docs/developers/permits-and-rpc.md).
- **Add-ons are untrusted input.** The installer validates the manifest and imports, rejects name conflicts, installs declared npm requirements with scripts disabled, and swaps directories atomically.

<p align="center">
  <img src="./assets/readme/permits.svg" width="100%" alt="A permit check: /ban requires mod.ban, no permit exists for the user or channel, and a role permit granting mod.* allows the command on the role tier">
</p>

## Quick start

Docker Compose is the shortest path. You need Docker with Compose v2 and a Discord application with the Server Members, Message Content, and Presence intents enabled.

```sh
git clone https://github.com/lumi-devs/Lumi.git && cd Lumi
cp .env.example .env
# edit .env: BOT_TOKEN, OWNER_IDS, POSTGRES_PASSWORD, REDIS_PASSWORD,
# RPC_INTERNAL_TOKEN, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET
docker compose pull
docker compose up -d
docker compose logs -f bot
```

Compose waits for PostgreSQL and Redis, applies migrations once, starts the bot, then starts the dashboard. The bot is ready when `curl -fsS http://127.0.0.1:8091/healthz` exits successfully. In Discord, `/ping` answers and `/lumi` opens the server panel.

Set `LUMI_TAG` in `.env` to the tag from the [releases page](https://github.com/lumi-devs/Lumi/releases) before `docker compose pull`. The release workflow only moves `latest` on stable tags.

[SETUP.md](SETUP.md) covers the Discord app, invite URL, dashboard login, upgrades, backups, and troubleshooting.

## Dashboard

The dashboard is optional. Compose starts it by default; the bot runs without it.

By default, sign in with Discord OAuth2 at `http://localhost:4173/auth/login` to manage modules, permits, cases, tickets, logs, and server settings. It calls the bot over an internal HTTP RPC endpoint on `:8091` and keeps sessions in Redis.

The Add-ons tab is restricted to bot owners, because installing an add-on runs code from a git repository.

## Add-ons

Add-ons come from git repositories. Each add-on directory has a `manifest.json`; install it from the Add-ons tab. The installer resolves the module in the repository, validates imports and name conflicts, installs declared npm requirements with `--ignore-scripts`, and swaps the directory atomically. A failed update restores the previous commit. Pinned add-ons skip updates, and scheduled auto-update holds a 15-minute Redis lock so one replica updates at a time.

- [Write an add-on](docs/authoring/addon.md)
- [Package and distribute add-ons](docs/authoring/packaging.md)

## Requirements and deployment

| Need        | Detail                                                             |
| :---------- | :----------------------------------------------------------------- |
| Docker      | Engine with Compose v2                                             |
| Discord app | Server Members, Message Content, and Presence intents              |
| Data        | PostgreSQL 18+ and Redis 8+; Compose starts both                   |
| Runtime     | Bun 1.4.4+ only when running from source                           |
| Memory      | About 1 GB for the single-node bot, database, cache, and dashboard |
| Audio       | A reachable NodeLink or Lavalink v4 node for Music & Audio         |

Images are published for `linux/amd64` and `linux/arm64` at `ghcr.io/lumi-devs/lumi-bot` and `ghcr.io/lumi-devs/lumi-dashboard`. Releases are tag-driven; set `LUMI_TAG` in `.env` to pin one. [Deployment](docs/operations/deployment.md) covers health endpoints, metrics, and sharding.

## Development

```sh
bun install
bun run typecheck
bun run lint
bun run test
bun run build
```

`bun run verify` runs typecheck, Biome, and the test suite. Database-backed tests need PostgreSQL and Redis; `nix develop` provides Bun, Node, PostgreSQL, and Redis from the repository's pinned toolchain.

Running from source uses `bun run setup`, which writes `.env`, generates secrets, checks connectivity, generates the Prisma client, and applies migrations. [SETUP.md](SETUP.md#running-from-source) has the full sequence.

## Documentation

- **Operators:** [Setup](SETUP.md), [Deployment](docs/operations/deployment.md), [Security policy](SECURITY.md)
- **Module authors:** [Write a module](docs/authoring/module.md), [Write an add-on](docs/authoring/addon.md), [Package add-ons](docs/authoring/packaging.md)
- **Contributors:** [Documentation index](docs/README.md), [Architecture overview](docs/architecture/overview.md), [CI](docs/operations/ci.md), [Load testing](docs/operations/load-testing.md), [AGENTS.md](AGENTS.md)

Security fixes land on the latest 2.x release. Report vulnerabilities privately through the advisory flow in [SECURITY.md](SECURITY.md).

Built with [Bun](https://bun.sh), [discord.js](https://discord.js.org), [Prisma](https://www.prisma.io), [PostgreSQL](https://www.postgresql.org), [Redis](https://redis.io), and [SvelteKit](https://svelte.dev/docs/kit).
