# Requirements: Lumi v2

**Defined:** 2026-11-30
**Core Value:** Rock-solid, zero-leak modular architecture with strictly isolated toggleable feature modules, multi-replica cache coherence, and safe Components V2 presentation.

## v1 Requirements

### Architecture & Modularity

- [ ] **ARCH-01**: `src/core/` and `src/admin/` do not circularly import each other; admin panel acts as a pure consumer.
- [ ] **ARCH-02**: Core and Admin subsystems never directly import files from `modules/`; module admin panels are registered dynamically via `defineModule`.
- [ ] **ARCH-03**: Prefix command dispatcher uses a type-safe `CommandContext` instead of a 170-line synthetic interaction shim cast via `as never`.
- [ ] **ARCH-04**: `BotServices` has no null-cast initialization placeholders like `addons: null as unknown as AddonManager`.

### Caching & Consistency

- [ ] **CACHE-01**: `@lumi/cache` supports per-namespace L1 TTL configuration and active periodic pruning of expired entries.
- [ ] **CACHE-02**: Cached permit evaluations are invalidated immediately when Discord member roles change.

### Dashboard & RPC Convergence

- [ ] **DASH-01**: Dashboard server actions do not write directly to PostgreSQL or Redis for live module state; all mutations execute via authenticated bot RPC.
- [ ] **DASH-02**: RPC router enforces granular route validation and consistent error responses.

### Audio & Resilience

- [ ] **AUDIO-01**: Audio player gracefully recovers track playback when Discord gateway resumes voice server updates without detaching.
- [ ] **AUDIO-02**: Audio clustering memory usage is bounded and documented.

## Out of Scope

| Feature                         | Reason                                               |
| ------------------------------- | ---------------------------------------------------- |
| Legacy Discord Embeds           | Banned per design specification; Components V2 only. |
| Global mutable state singletons | Violates multi-process sharding consistency.         |
| Idempotent raw DDL migrations   | Versioned Prisma migrations only.                    |

## Traceability

| Requirement | Phase   | Status  |
| ----------- | ------- | ------- |
| ARCH-01     | Phase 1 | Pending |
| ARCH-02     | Phase 1 | Pending |
| ARCH-04     | Phase 1 | Pending |
| CACHE-01    | Phase 2 | Pending |
| CACHE-02    | Phase 2 | Pending |
| ARCH-03     | Phase 3 | Pending |
| DASH-01     | Phase 4 | Pending |
| DASH-02     | Phase 4 | Pending |
| AUDIO-01    | Phase 5 | Pending |
| AUDIO-02    | Phase 5 | Pending |

**Coverage:**

- v1 requirements: 10 total
- Mapped to phases: 10
- Unmapped: 0 ✓

---

_Requirements defined: 2026-11-30_
_Last updated: 2026-11-30 after initial definition_
