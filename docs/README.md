# Lumi v2 documentation

Lumi v2 is a self-hosted Discord bot built on Bun, TypeScript, PostgreSQL 18 with Prisma, Redis 8, and
an optional SvelteKit dashboard.

## Start here

- **[Setup](../SETUP.md)**: Docker quick start, environment variables, day-2 operations, and common failures.
- **[Architecture overview](./architecture/overview.md)**: monorepo layout, caching, module runtime, and the dashboard boundary.

## Authoring

- **[First-party module](./authoring/module.md)**: `manifest.json`, `defineModule`, config schema, commands, components, listeners, tasks, permits, `dataLifecycle`, testing, and a runnable example.
- **[Third-party add-on](./authoring/addon.md)**: the same surface, the validator's blocked and advisory findings, what is not isolated, and install/update/pin.
- **[Packaging](./authoring/packaging.md)**: required files, `requirements` specs, archive layout, version rules, and the `addon:validate` flow.

## Reference

- **[`@lumi/module-kit`](./developers/module-kit.md)**: `ScopedDataStore`, `ModuleServices`, components routing, helpers, locks, and test mocks.
- **[Permits and RPC](./developers/permits-and-rpc.md)**: permit evaluation and the internal HTTP contract.
- **[Version guarantees](./developers/version-guarantees.md)**: `apiVersion: 2` compatibility policy.
- **[Security and moderation](./developers/security-and-moderation.md)**: regex safety, lock TTLs, role hierarchy, and hardening.

## Operations

- **[Deployment](./operations/deployment.md)**: Compose layout, migrations, health probes, metrics, sharding, and dashboard deployment.

## Contributor material

- **[AGENTS.md](../AGENTS.md)**: repository invariants and verification commands.
- **[agents/00-index.md](../agents/00-index.md)**: internal architecture notes, domain notes, and workflows.
- **[agents/audits.md](../agents/audits.md)**: current audit notes. Historical scouts are archived under `.planning/audit-2026-12/`.
- **[Reference bot map](./architecture/reference-bots-map.md)**: patterns Lumi v2 borrows from YAGPDB, Red-DiscordBot, and Skyra.
