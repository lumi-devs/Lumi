# Lumi v2 Documentation

Lumi v2 is a self-hosted, modular Discord bot platform built on **Bun**, **TypeScript**, **PostgreSQL 18+ (Prisma)**, **Redis 8+**, and a decoupled **SvelteKit** management dashboard.

---

## 1. Getting Started & Operations

- **[Setup Guide](../SETUP.md)** — Guided setup (`bun run setup`), Docker Compose, Nix, Ubuntu/Debian, Arch Linux, Windows/WSL2, and systemd service templates.
- **[Production Deployment & Operations](./operations/deployment.md)** — Container architecture, PostgreSQL & Redis tuning, `/healthz` & `/readyz` probes, graceful drain shutdown, Prometheus `/metrics`, and backup/restore runbooks.

## 2. Architecture & Reference Synthesis

- **[System Architecture Overview](./architecture/overview.md)** — Monorepo layout, bot core boot sequence, 3-tier cache hierarchy with circuit breaker and pub/sub invalidation, topological module DAG runtime, and dashboard/RPC boundaries.
- **[Reference Bot Architectures Map](./architecture/reference-bots-map.md)** — Complete structural mapping of **YAGPDB**, **CorwinDev/Discord-Bot**, **Red-DiscordBot**, and **Skyra** patterns, and how Lumi v2 synthesizes them.

## 3. Module & Addon Development

- **[Module Authoring Guide](./developers/module-authoring.md)** — Building first-party modules with `manifest.json`, `defineModule()`, declarative `botPermissions`/`userPermissions` preconditions, listeners, cron tasks, `dataLifecycle` GDPR hooks, Components V2 UI, and decoupled `admin.ts` panels.
- **[`@lumi/module-kit` & First-Class Add-on APIs](./developers/module-kit.md)** — Complete SDK reference for `ScopedDataStore`, `services.cache`/`paths`/`capabilities`/`modlog`/`rpc`, `rpcRoutes`, `components` routing, `onReady`/`onCommandError`, `readTypedConfig`, `hasPermitAccess`, `canManageRole`, and `safeFetchImage`.
- **[Security & Moderation Hardening](./developers/security-and-moderation.md)** — ReDoS-safe regex compilation, lock TTL validation, role hierarchy guards, and hardening across `antinuke`, `betrayal`, `panic`, `automod`, `join-gate`, `verification`, `backups`, and `mod`.
- **[Addon Security & Publishing Guide](./developers/addon-security.md)** — Third-party addon packaging, `manifest.json` compatibility (`minBotVersion`, `maxBotVersion`, `endUserDataStatement`), static AST/import sandbox rules, SSRF & commit pinning, and `bun add` isolation.
- **[Permits & Internal RPC Reference](./developers/permits-and-rpc.md)** — Numbered permit chains, wildcards, schedules, conditions, `explainPermit`, and the loopback/token-authenticated HTTP RPC contract.
- **[Version Guarantees & Compatibility](./developers/version-guarantees.md)** — `apiVersion: 2` stability guarantees, semver range enforcement, and breaking-change policy.

## 4. Contributor & Agent Specifications

- **[AGENTS.md](../AGENTS.md)** — Repository non-negotiables and engineering contracts.
- **[Agent Cartography Index](../agents/00-index.md)** — Deep-dive internal architecture specs, domain models, and audit reports.
