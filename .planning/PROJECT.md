# Lumi v2

## What This Is

Lumi v2 is a modular, high-performance Discord bot, administrative web dashboard, and extensible addon runtime built on Bun, TypeScript, PostgreSQL, and Redis. It provides modular server administration, RBAC permit trees, ticket panels, leveling, economy, moderation, temporary voice channels, audio streaming, and an SSR SvelteKit control panel.

## Core Value

Rock-solid, zero-leak modular architecture with strictly isolated toggleable feature modules, multi-replica cache coherence, and safe Components V2 presentation.

## Requirements

### Validated

- ✓ Discord Gateway v10 client connection with sharding support — v2.0
- ✓ Dynamic DAG module loading with semver dependencies — v2.0
- ✓ Multi-tier L1 LRU + L2 Redis cache with pub/sub invalidation — v2.0
- ✓ Dynamic RBAC permit node evaluator with wildcard and time-based conditions — v2.0
- ✓ Components V2 card presentation engine (`@lumi/ui`) — v2.0
- ✓ SvelteKit SSR administrative web dashboard on port 4173 — v2.0

### Active

- [ ] **ARCH-01**: Decouple `src/core` and `src/admin` circular dependencies.
- [ ] **ARCH-02**: Eliminate downward imports of downstream module admin panels (`modules/*/admin.js`).
- [ ] **ARCH-03**: Replace ad-hoc synthetic duck-typed prefix interaction shims with unified `CommandContext`.
- [ ] **ARCH-04**: Eliminate cyclic service locator initialization hacks in `BotServices`.
- [ ] **CACHE-01**: Implement namespace-aware L1 TTLs and active timer-based eviction sweeps in `@lumi/cache`.
- [ ] **CACHE-02**: Invalidate cached user permit evaluation on Discord member role updates.
- [ ] **DASH-01**: Eliminate direct DB and Redis mutations in `apps/dashboard`; route guild operations through authenticated bot RPC.
- [ ] **AUDIO-01**: Harden audio subsystem against Discord Gateway voice reconnect detaches and race conditions.

### Out of Scope

- Legacy embeds (`EmbedBuilder`) — Strictly banned in favor of Components V2 cards.
- Redis Cluster / Sentinel — Unnecessary complexity; single Redis endpoint with pub/sub invalidation bus meets SLA.
- In-memory process-local state — All mutable guild state must be persisted via Redis or PostgreSQL.

## Context

Brownfield repository with existing codebase map in `.planning/codebase/`.
Detailed technical debt, known bugs, security considerations, and fragile areas are cataloged in `.planning/codebase/CONCERNS.md`.

## Constraints

- **Runtime**: Bun >=1.4.4 for bot process; Node.js 24 LTS for containerized dashboard.
- **Language**: Strict TypeScript with `verbatimModuleSyntax` and zero `any` usage.
- **UI**: Components V2 exclusively (`@lumi/ui`); never use `EmbedBuilder`.
- **Database**: PostgreSQL 15+ via Prisma with versioned migrations only.
- **Cache**: Redis 7+ with exact-key pub/sub invalidation.

## Key Decisions

| Decision                      | Rationale                                                                | Outcome   |
| ----------------------------- | ------------------------------------------------------------------------ | --------- |
| All modules toggleable        | No privileged core module; pure modularity                               | ✓ Good    |
| Components V2 only            | Unified brand and UI consistency across Discord clients                  | ✓ Good    |
| Invalidation Bus over Pub/Sub | Exact-key invalidation allows multi-replica scale                        | ✓ Good    |
| Comprehensive Milestone 1     | Address core decoupling, cache, shims, dashboard RPC, and audio together | — Pending |

---

_Last updated: 2026-11-30 after codebase mapping and brownfield onboarding_
