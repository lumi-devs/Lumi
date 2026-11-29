# Lumi v2 Documentation

Lumi v2 is a self-hosted Discord bot built on **Bun**, **TypeScript**, **PostgreSQL 18+ (Prisma)**, **Redis 8+**, and a **SvelteKit** web dashboard.

---

## 1. Setup & Operations

- **[Setup Guide](../SETUP.md)** — Docker Compose, `bun run setup`, Nix, Ubuntu/Debian, Arch Linux, Windows/WSL2, and systemd units.
- **[Deployment & Operations](./operations/deployment.md)** — Container layout, Postgres & Redis tuning, `/healthz` & `/readyz` probes, graceful shutdown, `/metrics`, and backup/restore steps.

## 2. Architecture

- **[System Architecture Overview](./architecture/overview.md)** — Monorepo layout, boot sequence, 3-tier cache with circuit breaker and pub/sub invalidation, module DAG runtime, and dashboard/RPC boundaries.
- **[Reference Bot Architectures Map](./architecture/reference-bots-map.md)** — How Lumi v2 adapts patterns from YAGPDB, CorwinDev/Discord-Bot, Red-DiscordBot, and Skyra.

## 3. Modules & Add-ons

- **[Module Authoring Guide](./developers/module-authoring.md)** — Building first-party modules (`manifest.json`, `defineModule()`, permissions, listeners, cron tasks, `dataLifecycle`, Components V2, and `admin.ts` panels).
- **[`@lumi/module-kit` API Reference](./developers/module-kit.md)** — Contract-first SDK reference for `ScopedDataStore`, `ModuleServices`, `components` routing, helpers, locks, and testing mocks.
- **[Security & Moderation Hardening](./developers/security-and-moderation.md)** — ReDoS-safe regexes, lock TTLs, role hierarchy checks, and module-level hardening.
- **[Addon Security & Publishing](./developers/addon-security.md)** — Third-party addon packaging, `manifest.json` fields, static AST/import sandbox rules, SSRF & commit pinning, and `bun add` isolation.
- **[Permits & Internal RPC](./developers/permits-and-rpc.md)** — Permit chains, wildcards, schedules, conditions, `explainPermit`, and the token-authenticated HTTP RPC contract.
- **[Version Guarantees](./developers/version-guarantees.md)** — `apiVersion: 2` stability guarantees, semver enforcement, and breaking-change policy.

## 4. Contributor Specs

- **[AGENTS.md](../AGENTS.md)** — Repository rules and engineering contracts.
- **[Agent Cartography Index](../agents/00-index.md)** — Internal architecture specs, domain models, and audit reports.
