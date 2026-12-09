# Lumi documentation

Lumi is a self-hosted Discord bot for moderation, security, tickets, role automation, and community
features. It runs on Bun with PostgreSQL and Redis, and ships with an optional web dashboard.

## Start here

- [Setup](../SETUP.md): install with Docker, configure `.env`, sign in to the dashboard, and fix
  common problems.
- [Features and the shop](./guides/economy-shop.md): enable modules, open `/admin`, and set up shop
  items, timed roles, sales, and perks.
- [Architecture overview](./architecture/overview.md): how the pieces fit together.

## Writing extensions

- [Built-in module](./authoring/module.md): create a module in `modules/`.
- [Add-on](./authoring/addon.md): create an add-on that operators can install from a repository.
- [Packaging](./authoring/packaging.md): version, validate, and distribute an add-on.

## Reference

- [Module kit](./developers/module-kit.md): the service object, data scopes, locks, and test mocks.
- [Permits and RPC](./developers/permits-and-rpc.md): how permission checks and the dashboard API work.
- [Version guarantees](./developers/version-guarantees.md): what `apiVersion` means for compatibility.
- [Security and moderation](./developers/security-and-moderation.md): regex limits, lock TTLs, and
  role hierarchy checks.
- [Deployment](./operations/deployment.md): production Compose, health checks, metrics, and sharding.
- [Continuous integration](./operations/ci.md): CI jobs, coverage gate, supply-chain checks, and releases.

## For contributors

- [AGENTS.md](../AGENTS.md): repository rules and the commands to verify a change.
- [agents/00-index.md](../agents/00-index.md): internal architecture and workflow notes.
- [Reference bot map](./architecture/reference-bots-map.md): patterns borrowed from other bots.
