# Lumi v2 index

Navigation for AI agents and developers working on Lumi v2. Every specification, domain model,
convention, workflow, and research note that is still current is indexed here.

---

## 0. Public documentation (`docs/`)

| Document                                                            | Purpose                                                                                                                                              |
| :------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| [docs/README.md](../docs/README.md)                                 | Public documentation index for operators and add-on authors (complete index).                                                                        |
| [guides/economy-shop.md](../docs/guides/economy-shop.md)            | Operator guide for enabling modules, `/admin`, shop items, timed roles, sales, and perks.                                                            |
| [modules/audio.md](../docs/modules/audio.md)                        | Music and audio module: voice playback, queues, filters, lyrics, and saved tracks.                                                                   |
| [modules/automod.md](../docs/modules/automod.md)                    | Automod module: heat-based message screening, per-rule actions, and dry runs.                                                                        |
| [modules/backups.md](../docs/modules/backups.md)                    | Backups module: scheduled role and channel snapshots with verified restores.                                                                         |
| [modules/economy.md](../docs/modules/economy.md)                    | Economy module: wallets, banks, rewards, transfers, the shop, and the lottery.                                                                       |
| [modules/logging.md](../docs/modules/logging.md)                    | Logging module: per-category audit logs for members, messages, roles, channels, voice, server, and moderation.                                       |
| [modules/moderation.md](../docs/modules/moderation.md)              | Moderation module: cases, bans, timeouts, appeals, restriction roles, case search, and audit reconciliation.                                         |
| [modules/snipe.md](../docs/modules/snipe.md)                        | Snipe module: recently deleted and edited messages in a channel.                                                                                     |
| [modules/tickets.md](../docs/modules/tickets.md)                    | Tickets module: private support threads, priorities, SLAs, and inactivity handling.                                                                  |
| [overview.md](../docs/architecture/overview.md)                     | System architecture, Mermaid diagrams, 3-tier cache, and module DAG lifecycle.                                                                       |
| [reference-bots-map.md](../docs/architecture/reference-bots-map.md) | Structural map of the patterns borrowed from YAGPDB, Red-DiscordBot, and Skyra.                                                                      |
| [deployment.md](../docs/operations/deployment.md)                   | Production Compose, health probes, metrics, sharding, and dashboard deployment.                                                                      |
| [deploy-rollback.md](../docs/operations/deploy-rollback.md)         | Deploy and rollback drill for the Pi/VPS: build, tag, migrate, per-slice smoke, rollback.                                                            |
| [backup-restore.md](../docs/operations/backup-restore.md)           | Backup restore runbook: verify, dry-run, restore, and roll back a server structure snapshot.                                                         |
| [load-testing.md](../docs/operations/load-testing.md)               | HTTP and synthetic-guild load harnesses, measured 1k/10k results, 100k extrapolation.                                                                |
| [ci.md](../docs/operations/ci.md)                                   | CI jobs, coverage gate, supply-chain checks, manual load tests, and the tag-driven release.                                                          |
| [release-notes-v2.1.0.md](../docs/operations/release-notes-v2.1.0.md) | Release notes for v2.1.0: breaking changes, migrations, and module/dashboard updates.                                                              |
| [authoring/module.md](../docs/authoring/module.md)                  | First-party module guide: manifest, `defineModule`, commands, components, listeners, tasks, permissions, `dataLifecycle`, testing, runnable example. |
| [authoring/addon.md](../docs/authoring/addon.md)                    | Third-party add-on guide: the same surface, guideline findings, what is not isolated, install/update/pin.                                            |
| [authoring/packaging.md](../docs/authoring/packaging.md)            | Packaging: required files, `requirements`, archives, version rules, `addon:validate` and the missing `addon:package`.                                |
| [module-kit.md](../docs/developers/module-kit.md)                   | `@lumi/module-kit` API reference: data store, services, helpers, locks, testing.                                                                     |
| [permits-and-rpc.md](../docs/developers/permits-and-rpc.md)         | Permit evaluation and the internal HTTP RPC contract.                                                                                                |
| [security-and-moderation.md](../docs/developers/security-and-moderation.md) | Security and moderation reference: regex limits, lock TTLs, and role hierarchy checks.                                                       |
| [version-guarantees.md](../docs/developers/version-guarantees.md)   | `apiVersion: 3` guarantees and compatibility policy.                                                                                                 |

---

## 1. System architecture (`agents/architecture/`)

| Document                                                                        | Purpose                                                                                                          |
| :------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------- |
| [architecture.md](./architecture/architecture.md)                               | Monorepo layout, boot sequence, process model, RPC endpoints, and service lifecycles.                            |
| [services.md](./architecture/services.md)                                       | `BotServices` vs `ModuleServices`, the single projection, composition root, and late-bound dependencies.         |
| [modules.md](./architecture/modules.md)                                         | Module runtime engine, lifecycle hooks, and the topological DAG loader.                                          |
| [module-data.md](./architecture/module-data.md)                                 | Scoped module state in `module_data`, with scope constraints and retention.                                      |
| [cache.md](./architecture/cache.md)                                             | Caching contracts, TTL budgets, keyspaces, invalidation bus, and single-flight rules.                            |
| [redis.md](./architecture/redis.md)                                             | Redis client configuration, key namespaces, distributed locks, and rate limits.                                  |
| [db.md](./architecture/db.md)                                                   | Prisma conventions, PostgreSQL schema, repositories, migrations, and seeding.                                    |
| [commands.md](./architecture/commands.md)                                       | Slash and prefix dispatch, command policy (disable, ignored channels, auto-delete), autocomplete, and cooldowns. |
| [permissions.md](./architecture/permissions.md)                                 | Permit chains, node hierarchy, wildcard resolution, and evaluation.                                              |
| [downloader.md](./architecture/downloader.md)                                   | Add-on git manager, SSRF guard, directory layout, static validation, and manifest checks.                        |
| [cron.md](./architecture/cron.md)                                               | Five-field cron parser, timezone evaluator, and durable scheduled-job leases (`@lumi/cron`, `@lumi/scheduler`).  |
| [dashboard.md](./architecture/dashboard.md)                                     | SvelteKit SSR dashboard, OAuth sessions, and RPC calls.                                                          |
| [rpc-and-dashboard-contracts.md](./architecture/rpc-and-dashboard-contracts.md) | Endpoint-by-endpoint RPC contract and cache invalidation flow.                                                   |

---

## 2. Feature domains (`agents/domains/`)

| Document                                             | Purpose                                                                                     |
| :--------------------------------------------------- | :------------------------------------------------------------------------------------------ |
| [role-automation.md](./domains/role-automation.md)   | Autorole on join, sticky role snapshots, voice channel roles, and resumable bulk role jobs. |
| [economy.md](./domains/economy.md)                   | Currency, shop items, global catalogue, timed roles, and the perk registry contract.        |
| [role-menus.md](./domains/role-menus.md)             | Button, select, and reaction role menus, including temporary roles.                         |
| [reminders.md](./domains/reminders.md)               | Reminder parsing, recurrence, delivery, and storage.                                        |
| [tickets.md](./domains/tickets.md)                   | Ticket panels, private threads, claim/close flows, and transcripts.                         |
| [stats.md](./domains/stats.md)                       | Message and voice analytics, rolling counters, aggregation, and stats cards.                |
| [verification-web.md](./domains/verification-web.md) | Web verification: token exchange, captcha, and role assignment.                             |
| [ui.md](./domains/ui.md)                             | `@lumi/ui` card system: containers, sections, buttons, limits, and modals.                  |
| [audio.md](./domains/audio.md)                       | Audio subsystem: engine selection, node failover, queue, controls, search, and filters.     |
| [tempvc.md](./domains/tempvc.md)                     | Join-to-create voice channels, caching, expiry timers, and control panels.                  |
| [moderation.md](./domains/moderation.md)             | Cases, modlog truth, appeals, reconciliation, search/archive, warnings, and restrictions.   |
| [security.md](./domains/security.md)                 | Automod heat engine, antinuke, join gate, verification, panic, backups, and restore drills. |
| [logging.md](./domains/logging.md)                   | Guild event logging: member, role, channel, voice, server, and message routes.              |
| [utility.md](./domains/utility.md)                   | AFK, info, nick, reminders, snipe, and TempVC utilities.                                    |

---

## 3. Engineering conventions (`agents/conventions/`)

| Document                                       | Purpose                                                              |
| :--------------------------------------------- | :------------------------------------------------------------------- |
| [conventions.md](./conventions/conventions.md) | ESM imports, error handling, structured logging, and lint standards. |
| [testing.md](./conventions/testing.md)         | Vitest layout, mock services, and database-backed suites.            |

---

## 4. Workflows (`agents/workflows/`)

| Document                                                               | Purpose                                                                                                      |
| :--------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| [addon-dev-guide.md](./workflows/addon-dev-guide.md)                   | Add-on development walkthrough, security model, and packaging.                                               |
| [module-dev-guide.md](./workflows/module-dev-guide.md)                 | First-party module walkthrough: commands, listeners, tasks, and config.                                      |
| [migration-guide.md](./workflows/migration-guide.md)                   | V1 to V2 migration runbook.                                                                                  |
| [operations.md](./workflows/operations.md)                             | Environment variables, Docker run, metrics, health probes, CI/release, and load testing.                     |
| [sharding.md](./workflows/sharding.md)                                 | Capacity math, exact shard layouts, identify budget, rolling deploy, rebalance, failover, and what to watch. |
| [addon-audit-and-security.md](./workflows/addon-audit-and-security.md) | Add-on review checklist and validator findings.                                                              |

---

## 5. Research (`agents/research/`)

Every file in this directory is a point-in-time study, not a current
specification. Read it for context and comparisons; verify any claim against the
code before relying on it.

| Document                                                                        | Topic                                                                |
| :------------------------------------------------------------------------------ | :------------------------------------------------------------------- |
| [reference-bots-reconnaissance.md](./research/reference-bots-reconnaissance.md) | Comparative architecture of YAGPDB, Discord-Bot, and Red-DiscordBot. |
| [reference-bots-deep-dive.md](./research/reference-bots-deep-dive.md)           | Deep dive on each reference bot and what Lumi v2 borrowed.           |
| [001-caching-patterns.md](./research/001-caching-patterns.md)                   | Caching patterns, latency budgets, and single-flight coalescing.     |
| [002-yagpdb-deep-dive.md](./research/002-yagpdb-deep-dive.md)                   | YAGPDB: shard orchestration, event pipeline, and Redis pub/sub.      |
| [003-skyra-deep-dive.md](./research/003-skyra-deep-dive.md)                     | Skyra: framework, worker pools, and per-guild locks.                 |
| [004-redbot-deep-dive.md](./research/004-redbot-deep-dive.md)                   | Red-DiscordBot: cog lifecycle, drivers, and JSON-RPC daemon.         |
| [cache-audit.md](./research/cache-audit.md)                                     | Cache implementation gaps and desynchronization vectors.             |
| [dashboard-data-flow-audit.md](./research/dashboard-data-flow-audit.md)         | Dashboard data flow and RPC synchronization.                         |
| [LumiDevExAudit.md](./research/LumiDevExAudit.md)                               | Developer experience, Nix/Bun reproducibility, and Docker readiness. |
| [redbot-architecture-audit.md](./research/redbot-architecture-audit.md)         | Red-DiscordBot architecture audit.                                   |
| [skyra-deep-audit.md](./research/skyra-deep-audit.md)                           | Skyra architecture audit.                                            |
| [yagpdb_audit.md](./research/yagpdb_audit.md)                                   | YAGPDB architecture audit.                                           |

---

## Archive

Current audit notes: [audits.md](./audits.md). Point-in-time scouts are archived
outside the public tree; the 2026-12 review, its findings, and the original
scout reports are under `.planning/audit-2026-12/` (see
`.planning/audit-2026-12/archive/`). They are history, not current contracts.
