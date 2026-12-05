# Roadmap: Lumi v2

## Overview

Comprehensive architectural hardening and resilience milestone addressing the foundational technical debt and stability concerns identified in the codebase mapping: decoupling core and admin subsystems, overhauling the two-tier cache with active eviction, eliminating fragile synthetic interaction shims, converging the dashboard onto authenticated RPC, and hardening audio against gateway reconnect races.

## Phases

- [ ] **Phase 1: Core Architectural Decoupling & Inversion Fixes** - Decouple `src/core` and `src/admin`, eliminate downward imports of `modules/*/admin.js`, and remove cyclic service initialization hacks.
- [ ] **Phase 2: Two-Tier Cache Overhaul & Invalidation Resilience** - Implement namespace-aware L1 TTLs, active timer-based eviction sweeps, and permit cache invalidation on Discord role changes.
- [ ] **Phase 3: Synthetic Interaction Removal & Command Context Unification** - Replace fragile 170-line duck-typed prefix interaction shims with a clean, unified `CommandContext` across `@lumi/module-kit`.
- [ ] **Phase 4: Dashboard & Bot RPC Convergence** - Eliminate direct database and Redis mutations in `apps/dashboard`; route all guild configuration operations through authenticated bot RPC.
- [ ] **Phase 5: Audio Subsystem Voice Resilience & Memory Optimization** - Resolve voice track detach races during Discord Gateway reconnects and optimize NodeLink memory footprint.

## Phase Details

### Phase 1: Core Architectural Decoupling & Inversion Fixes

**Goal**: Decouple `src/core/` and `src/admin/`, remove direct downward imports of `modules/**/admin.js`, and eliminate cyclic service locator hacks.
**Depends on**: Nothing (first phase)
**Requirements**: ARCH-01, ARCH-02, ARCH-04
**Success Criteria** (what must be TRUE):

1. `src/core/` does not import any symbols from `src/admin/`.
2. `src/admin/panel/registry.ts` no longer directly imports internal files from `modules/`.
3. `BotServices` is constructed without `as unknown as AddonManager` null assertions.
4. All existing tests pass and TypeScript check passes cleanly.
   **Plans**: 2 plans

Plans:

- [ ] 01-01: Decouple `src/core` from `src/admin` via event/action bus and dynamic registration.
- [ ] 01-02: Eliminate downward module imports in admin panel router and resolve `BotServices` cyclic initialization.

### Phase 2: Two-Tier Cache Overhaul & Invalidation Resilience

**Goal**: Enhance `@lumi/cache` with namespace-aware L1 TTLs, active periodic pruning of expired entries, and permit cache invalidation on Discord member updates.
**Depends on**: Phase 1
**Requirements**: CACHE-01, CACHE-02
**Success Criteria** (what must be TRUE):

1. Namespaces can configure distinct L1 TTL caps instead of being globally locked to 5000ms.
2. Expired L1 entries are periodically pruned by an active background timer.
3. Discord `guildMemberUpdate` gateway events evict cached permit evaluation records.
   **Plans**: 2 plans

Plans:

- [ ] 02-01: Implement configurable L1 TTLs and periodic eviction sweeps in `@lumi/cache`.
- [ ] 02-02: Connect Discord member role changes to permit cache invalidation bus.

### Phase 3: Synthetic Interaction Removal & Command Context Unification

**Goal**: Replace 170-line duck-typed synthetic interaction shims with a clean `CommandContext` interface.
**Depends on**: Phase 1
**Requirements**: ARCH-03
**Success Criteria** (what must be TRUE):

1. Prefix command execution does not cast synthetic objects via `as never`.
2. Command handlers receive typed context abstraction that works identically for slash and prefix invocations.
   **Plans**: 2 plans

Plans:

- [ ] 03-01: Introduce unified `CommandContext` in `@lumi/module-kit`.
- [ ] 03-02: Refactor prefix dispatcher and module command runners to use `CommandContext`.

### Phase 4: Dashboard & Bot RPC Convergence

**Goal**: Route all guild configuration mutations from SvelteKit dashboard through authenticated bot RPC.
**Depends on**: Phase 1
**Requirements**: DASH-01, DASH-02
**Success Criteria** (what must be TRUE):

1. SvelteKit dashboard actions do not write directly to `guild_modules` or `settings` in PostgreSQL.
2. All guild mutations pass through token-guarded RPC endpoints on port 8091.
   **Plans**: 2 plans

Plans:

- [ ] 04-01: Add missing RPC endpoints for full guild configuration and module management.
- [ ] 04-02: Refactor dashboard server actions to call RPC client instead of Prisma directly.

### Phase 5: Audio Subsystem Voice Resilience & Memory Optimization

**Goal**: Resolve audio track detach races during Discord Gateway reconnects and optimize NodeLink memory.
**Depends on**: Phase 1
**Requirements**: AUDIO-01, AUDIO-02
**Success Criteria** (what must be TRUE):

1. Audio player automatically recovers playback when voice state updates reconnect without dropping the session.
2. Clustered audio memory documentation and tuning guidelines are established.
   **Plans**: 1 plan

Plans:

- [ ] 05-01: Harden Shoukaku voice event listeners and reconnection state machine.

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3 → 4 → 5

| Phase                            | Plans Complete | Status      | Completed |
| -------------------------------- | -------------- | ----------- | --------- |
| 1. Core Architectural Decoupling | 0/2            | Not started | -         |
| 2. Cache Overhaul & Resilience   | 0/2            | Not started | -         |
| 3. Command Context Unification   | 0/2            | Not started | -         |
| 4. Dashboard RPC Convergence     | 0/2            | Not started | -         |
| 5. Audio Subsystem Resilience    | 0/1            | Not started | -         |
