---
description: "Developer, authoring, operations, and setup documentation for Lumi v2."
---

# Lumi developer & operator documentation

User-facing module and feature guides live in the dedicated documentation site at [lumi-devs/Lumi-docs](https://github.com/lumi-devs/Lumi-docs). This repository retains setup, operations, module/add-on authoring, and developer reference docs.

## Setup & Operations

- [Setup](../SETUP.md): install with Docker or from source, fill in `.env`, and troubleshoot.
- [Deployment](./operations/deployment.md): production Compose, health checks, Prometheus metrics, and sharding.
- [Deploy and rollback drill](./operations/deploy-rollback.md): pre-flight checks, migration, smoke tests, and rollback.
- [Backup restore runbook](./operations/backup-restore.md): verify, dry-run, restore, and roll back a server snapshot.
- [Continuous integration](./operations/ci.md): CI jobs, coverage gate, supply-chain checks, and releases.
- [Load testing](./operations/load-testing.md): HTTP and synthetic-guild load harnesses.

## Writing Extensions

- [Built-in module](./authoring/module.md): create a module in `modules/`.
- [Add-on](./authoring/addon.md): create an add-on that operators can install from a git repository.
- [Packaging](./authoring/packaging.md): version, validate, and distribute an add-on.

## Developer Reference

- [Architecture overview](./architecture/overview.md): system architecture, 3-tier cache, and module DAG lifecycle.
- [Module kit](./developers/module-kit.md): `ModuleServices`, data scopes, locks, and test mocks.
- [Permits and RPC](./developers/permits-and-rpc.md): permission evaluation and the internal HTTP RPC API.
- [Version guarantees](./developers/version-guarantees.md): `apiVersion` compatibility policy.
- [Security and moderation](./developers/security-and-moderation.md): regex limits, lock TTLs, and role hierarchy checks.
- [Reference bot map](./architecture/reference-bots-map.md): patterns borrowed from other bots.

## Contributors

- [AGENTS.md](../AGENTS.md): repository rules and verification commands.
- [agents/00-index.md](../agents/00-index.md): internal architecture and workflow index.
