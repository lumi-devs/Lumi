---
description: "Index of Lumi documentation for operators and module authors, covering setup, modules, guides, deployment, and the module SDK."
---

# Lumi documentation

Lumi is a self-hosted Discord bot for moderation, security, tickets, role automation, and community
features. The bot runs on Bun with PostgreSQL and Redis, an optional SvelteKit dashboard provides server
management outside Discord, and the pages below are grouped by task.

## Start here

- [Setup](../SETUP.md): install with Docker, fill in `.env`, sign in to the dashboard, and fix common
  problems.
- [Feature and shop setup](./guides/economy-shop.md): enable modules, open `/lumi`, and sell roles,
  timed rentals, and perks.
- [Architecture overview](./architecture/overview.md): how the bot, dashboard, and packages fit
  together.

## Modules

- [Moderation](./modules/moderation.md): cases, bans, timeouts, appeals, restriction roles, and audit
  reconciliation.
- [Automod](./modules/automod.md): heat-based message screening with per-rule actions and dry runs.
- [Logging](./modules/logging.md): per-category audit logs for members, messages, roles, channels,
  voice, server changes, and moderation.
- [Tickets](./modules/tickets.md): private support threads, priorities, SLAs, and inactivity handling.
- [Economy](./modules/economy.md): wallets, banks, rewards, transfers, the shop, and the lottery.
- [Backups](./modules/backups.md): scheduled role and channel snapshots with verified restores.
- [Music and audio](./modules/audio.md): voice playback, queues, filters, lyrics, and saved tracks.
- [Snipe](./modules/snipe.md): recently deleted and edited messages in a channel.

## Operations

- [Deployment](./operations/deployment.md): production Compose, environment variables, health checks,
  metrics, and sharding.
- [Deploy and rollback drill](./operations/deploy-rollback.md): pre-flight evidence, migration, per-slice
  smoke checks, and a timed rollback.
- [Backup restore runbook](./operations/backup-restore.md): verify, dry-run, restore, and roll back a
  server structure snapshot.
- [Continuous integration](./operations/ci.md): CI jobs, coverage, supply-chain checks, and releases.
- [Load testing](./operations/load-testing.md): the HTTP and synthetic-guild harnesses, flags, and
  recorded results.
- [Release notes for v2.1.0](./operations/release-notes-v2.1.0.md): breaking changes, migrations, and
  what changed in moderation, logging, audio, scaling, and the dashboard.

## Writing extensions

- [Built-in module](./authoring/module.md): create a module in `modules/`.
- [Add-on](./authoring/addon.md): create an add-on that operators can install from a repository.
- [Packaging](./authoring/packaging.md): version, validate, and distribute an add-on.

The guides cover a first-party module, an installable add-on, and packaging for distribution. All three
assume Bun 1.4.4 or newer and a checkout of this repository.

## Reference

- [Module kit](./developers/module-kit.md): the service object, data scopes, locks, and test mocks.
- [Permits and RPC](./developers/permits-and-rpc.md): how permission checks and the dashboard API work.
- [Version guarantees](./developers/version-guarantees.md): what `apiVersion` means for compatibility.
- [Security and moderation](./developers/security-and-moderation.md): regex limits, lock TTLs, and role
  hierarchy checks.

## For contributors

- [AGENTS.md](../AGENTS.md): repository rules and the commands to verify a change.
- [agents/00-index.md](../agents/00-index.md): internal architecture and workflow notes.
- [Reference bot map](./architecture/reference-bots-map.md): patterns borrowed from other bots.

The contributor pages describe repository rules, internal architecture, and patterns from other bots.
Read them before changing shared code or adding a subsystem.
