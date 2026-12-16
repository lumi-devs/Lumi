<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Lumi: a self-hosted Discord bot with 26 toggleable modules for moderation, security, community, roles, logging, and utility">
</p>

<p align="center">
  <a href="https://github.com/lumi-devs/Lumi/actions/workflows/ci.yml"><img src="https://github.com/lumi-devs/Lumi/actions/workflows/ci.yml/badge.svg?branch=v2/develop" alt="CI status on v2/develop"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/bun-%3E%3D1.4.4-000000?logo=bun&amp;logoColor=white" alt="Bun 1.4.4 or newer"></a>
  <a href="tsconfig.json"><img src="https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript 6"></a>
  <a href="https://github.com/lumi-devs/Lumi/pkgs/container/lumi-bot"><img src="https://img.shields.io/badge/image-ghcr.io%2Flumi--devs%2Flumi--bot-2496ED?logo=docker&amp;logoColor=white" alt="Container image on GHCR"></a>
</p>

Lumi is a self-hosted Discord bot for moderation, security, tickets, role automation, and community features. It runs on Bun with PostgreSQL and Redis, exposes an internal HTTP RPC API for external tools such as [lumi-dashboard](https://github.com/lumi-devs/lumi-dashboard), and exports Prometheus metrics. Your server data stays in a database you control.

> [!IMPORTANT]
> **Lumi v2 is pre-1.0 software.** Development happens on `v2/develop`, and schema or config keys can still change between commits.

## What you get

26 first-party modules ship in the repository. Every one is toggled per server from `/lumi` or the HTTP RPC API; turning one off hides its commands and stops its listeners for that server.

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

Moderation stores cases with a duration, reason, and an optional appeal thread. Tickets are private threads with claims, priorities, notes, tags, transcripts, and feedback. Automod scores messages with heat and 13 filters. Each `manifest.json` lists the module's category, config keys, dependencies, and defaults.

Music & Audio needs a reachable NodeLink or Lavalink v4 node to play. Set the `AUDIO_*` values in `.env` for your node.

## How it is put together

- **Core stays small; modules own features.** Always-on plumbing—gateway startup, command dispatch, permit evaluation, caching, scheduling, and the HTTP RPC server—lives in `src/` and `packages/`. Everything under `modules/` is discovered from its `manifest.json`, sorted by dependencies, and loaded dynamically.
- **One enablement record.** `GuildModule` in PostgreSQL is the single source of truth for whether a module is active in a server. Module config never duplicates an `enabled` flag.
- **Numbered permits.** Commands declare permission nodes such as `mod.ban`. Evaluation checks user, channel, and role permits in order, stopping at the first explicit grant or deny. Manage them in Discord with `/permit`.
- **Decoupled control & observability.** External dashboards and automation talk to the bearer-authenticated HTTP RPC API on `:8091` (`RPC_INTERNAL_TOKEN`), while Prometheus scrapes `/metrics` and `/readyz` on `:9090`.
- **Sandboxed add-ons.** Third-party add-ons are validated against banned DB/cache imports, installed with `--ignore-scripts`, and swapped atomically so a bad update rolls back cleanly.

<p align="center">
  <img src="./assets/readme/permits.svg" width="100%" alt="A permit check: /ban requires mod.ban, no permit exists for the user or channel, and a role permit granting mod.* allows the command on the role tier">
</p>

## Quick start

Docker Compose is the fastest way to run Lumi. You need Docker with Compose v2 and a Discord application with the Server Members, Message Content, and Presence intents enabled.

```sh
git clone https://github.com/lumi-devs/Lumi.git && cd Lumi
cp .env.example .env
# edit .env: BOT_TOKEN, OWNER_IDS, POSTGRES_PASSWORD, REDIS_PASSWORD, RPC_INTERNAL_TOKEN
docker compose pull
docker compose up -d
docker compose logs -f bot
```

Compose starts PostgreSQL and Redis, applies database migrations, and boots the bot. Once `curl -fsS http://127.0.0.1:8091/healthz` returns `200`, `/ping` and `/lumi` are ready in Discord.

See [SETUP.md](SETUP.md) for Discord app setup, invite URLs, upgrades, backups, and troubleshooting.

## Add-ons

Add-ons come from git repositories. Each add-on directory has a `manifest.json`; install and manage them via `/lumi` or the `/api/v1/addons` RPC endpoints. The installer resolves the module in the repository, validates imports and name conflicts, installs declared npm requirements with `--ignore-scripts`, and swaps the directory atomically. A failed update restores the previous commit. Pinned add-ons skip updates, and scheduled auto-update holds a 15-minute Redis lock so one replica updates at a time.

- [Write an add-on](docs/authoring/addon.md)
- [Package and distribute add-ons](docs/authoring/packaging.md)

## Requirements and deployment

| Need        | Detail                                                         |
| :---------- | :------------------------------------------------------------- |
| Docker      | Engine with Compose v2                                         |
| Discord app | Server Members, Message Content, and Presence intents          |
| Data        | PostgreSQL 18+ and Redis 8+; Compose starts both               |
| Runtime     | Bun 1.4.4+ only when running from source                       |
| Memory      | About 512 MB–1 GB for the single-node bot, database, and cache |
| Audio       | A reachable NodeLink or Lavalink v4 node for Music & Audio     |

Images are published for `linux/amd64` and `linux/arm64` at `ghcr.io/lumi-devs/lumi-bot`. [Deployment](docs/operations/deployment.md) covers health endpoints, Prometheus metrics, and sharding.

## Development

```sh
bun install
bun run typecheck
bun run lint
bun run test
bun run build
```

`bun run verify` runs typecheck, Biome, and the test suite. Database-backed tests need PostgreSQL and Redis; `nix develop` provides Bun, Node, PostgreSQL, and Redis from the repository's pinned toolchain.

Running from source uses `bun run setup`, which writes `.env`, generates secrets, checks connectivity, generates the Prisma client, and applies migrations. See [SETUP.md](SETUP.md#running-from-source) for the full sequence.

## Documentation

- **Operators:** [Setup](SETUP.md) · [Deployment](docs/operations/deployment.md) · [Deploy & rollback](docs/operations/deploy-rollback.md) · [Backup & restore](docs/operations/backup-restore.md) · [Security policy](SECURITY.md)
- **Module & add-on authors:** [Write a module](docs/authoring/module.md) · [Write an add-on](docs/authoring/addon.md) · [Package add-ons](docs/authoring/packaging.md) · [Module kit](docs/developers/module-kit.md)
- **Contributors:** [Docs index](docs/README.md) · [Architecture](docs/architecture/overview.md) · [Permits & RPC](docs/developers/permits-and-rpc.md) · [CI](docs/operations/ci.md) · [AGENTS.md](AGENTS.md)

Security fixes land on the latest 2.x release. Report vulnerabilities privately through [SECURITY.md](SECURITY.md).

Built with [Bun](https://bun.sh), [discord.js](https://discord.js.org), [Prisma](https://www.prisma.io), [PostgreSQL](https://www.postgresql.org), and [Redis](https://redis.io).
