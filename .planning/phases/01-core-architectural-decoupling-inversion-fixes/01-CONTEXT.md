# Phase 1: Core Architectural Decoupling & Inversion Fixes - Context

**Gathered:** 2026-11-30
**Status:** Ready for planning

<domain>
## Phase Boundary

Eliminate circular coupling between `src/core` and `src/admin`, remove direct downward imports of `modules/**/admin.js` in `src/admin/panel/registry.ts`, and eliminate cyclic service locator hacks in `BotServices` (`src/index.ts`).
</domain>

<decisions>
## Implementation Decisions

### 1. Module Admin Panel Registration Pattern

- **D-01:** Modules declare their interactive admin panel descriptors, views, and actions directly in `modules/<category>/<module>/admin.ts` and register them via an `admin` extension in `defineModule`. `ModuleManager` / `ModuleHost` registers them dynamically at module load time. — **Reversibility:** costly — Changes the public module manifest/definition contract in `@lumi/module-kit`.
- **D-02:** Remove all hardcoded downward imports of downstream modules in `src/admin/panel/registry.ts` (`modules/utility/tempvc/admin.js`, `modules/roles/autorole/admin.js`, `modules/roles/voiceroles/admin.js`, `modules/role-menus/menu/admin.js`). Admin Hub queries the active module registry dynamically by module name.

### 2. Core ↔ Admin Boundary Decoupling

- **D-03:** `src/core/` provides generic interaction routing and component registries (prefix and pattern customId matching) and remains completely decoupled from `src/admin/`. `src/admin/` registers its top-level commands (`/lumi`, `/permit`) and panel customId prefixes as ordinary consumers during application boot. — **Reversibility:** reversible — Internal refactor of dispatch registration in `src/core/dispatch.ts` and `src/admin/panel/HubPanel.ts`.

### 3. BotServices Staged Initialization

- **D-04:** Two-phase sealed initialization: construct `CoreServices` (Redis client, cache namespaces, DB helpers, InvalidationBus, ConfigService) first; construct `AddonManager` and `ModuleManager`; then seal and construct `BotServices` without any `addons: null as unknown as AddonManager` assertions. — **Reversibility:** reversible — Confined to `src/index.ts` and `src/core/contracts.ts`.

### 4. Backwards Compatibility Shims & Fallbacks Purge

- **D-05:** Strictly eliminate any backwards compatibility shims, legacy aliases, pass-through re-exports, and silent fallbacks touched by the refactor. Change callers directly; never retain fallback paths (enforcing AGENTS.md Hard Invariants). — **Reversibility:** one-way — Enforces strict breaking cleanup across callers.

### Claude's Discretion

- Choice of specific helper names and interface shapes for registering module admin descriptors inside `@lumi/module-kit`.
- Internal sorting and categorization logic for dynamic admin tabs.
</decisions>

<canonical_refs>

## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Core & Admin Cartography

- `agents/architecture/architecture.md` — Monorepo layout, runtime boundaries, boot sequence, and service lifetimes.
- `agents/architecture/services.md` — Composition root (`src/container.ts` / `src/index.ts`), DI contracts, and service lifetimes.
- `agents/architecture/modules.md` — Module runtime engine, lifecycle hooks, and DAG loader.
- `agents/audits/scout-src-core.md` §1.2 & §1.3 — Audit inventory of `src/core` and `src/admin` coupling and circular dependencies.
- `.planning/codebase/CONCERNS.md` §Tech Debt — Detailed technical debt descriptions for circular coupling and downward imports.
  </canonical_refs>

<code_context>

## Existing Code Insights

### Reusable Assets

- `packages/module-kit/src/index.ts` — Module definition builder and contract interfaces (`defineModule`, `ModuleDefinition`).
- `src/core/modules.ts` — `CommandRegistry` and `ModuleHost` managing module commands and event subscriptions.
- `src/core/dispatch.ts` — Central interaction dispatcher routing slash commands and customId components.

### Established Patterns

- All modules must be toggleable; no privileged core module.
- Components V2 exclusively for all user-facing interactions (`@lumi/ui`).
- Strict TypeScript with zero `any` declarations.

### Integration Points

- `src/index.ts:114-128` — Composition root where `BotServices` is assembled.
- `src/admin/panel/registry.ts` — Admin panel router currently containing downward module imports.
- `src/core/contracts.ts` — `BotServices` interface definition.
  </code_context>

<specifics>
## Specific Ideas

- Ensure `nix develop --command bun run typecheck` and `nix develop --command bunx biome check src/ packages/` pass cleanly after the refactoring.
</specifics>

<deferred>
## Deferred Ideas

- Phase 2: Two-tier cache per-namespace TTLs and active timer-based eviction sweeps.
- Phase 3: Synthetic duck-typed interaction shim elimination and `CommandContext` unification.
- Phase 4: Dashboard direct database/Redis access elimination and RPC convergence.
- Phase 5: Audio subsystem voice state reconnect race hardening.
</deferred>

---

_Phase: 1-Core Architectural Decoupling & Inversion Fixes_
_Context gathered: 2026-11-30_
