# Phase 1: Core Architectural Decoupling & Inversion Fixes - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-11-30
**Phase:** 1-Core Architectural Decoupling & Inversion Fixes
**Areas discussed:** Module Admin Panel Registration Pattern, Core ↔ Admin Boundary Decoupling, BotServices Staged Initialization, Backwards Compatibility Shims & Fallbacks Purge

---

## Module Admin Panel Registration Pattern

| Option                               | Description                                                                                                                                                                   | Selected |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Declarative `defineModule` Extension | Modules export admin views/actions via `admin.ts` and declare them in `defineModule`. `ModuleManager` registers them dynamically with zero hardcoded imports in `src/admin/`. | ✓        |
| Convention-based Dynamic Import      | Admin hub checks for `modules/<cat>/<mod>/admin.ts` dynamically at runtime when navigating the module's tab.                                                                  |          |

**User's choice:** Declarative `defineModule` Extension (`define_module_ext`)
**Notes:** Decouples `src/admin/panel/registry.ts` from hardcoded downward imports (`modules/utility/tempvc/admin.js`, `modules/roles/autorole/admin.js`, `modules/roles/voiceroles/admin.js`, `modules/role-menus/menu/admin.js`).

---

## Core ↔ Admin Boundary Decoupling

| Option                                   | Description                                                                                                                                                                       | Selected |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Capability / Component Registry in Core  | `src/core` provides generic interaction dispatch (customId matching) and knows nothing about `src/admin`. Admin registers its handlers at boot as an ordinary component consumer. | ✓        |
| Interface Injection via Composition Root | Define an abstract `AdminRouter` interface in `src/core/contracts.ts` and inject the concrete instance during `src/index.ts` boot.                                                |          |

**User's choice:** Capability / Component Registry in Core (`capability_registry`)
**Notes:** Enforces strict directional layering where `src/core` does not import `src/admin`.

---

## BotServices Staged Initialization

| Option                          | Description                                                                                                                                                                   | Selected |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Two-Phase Sealed Initialization | Bootstrap `CoreServices` (Redis, DB, Cache), construct `AddonManager` and `ModuleManager`, and construct fully-formed `BotServices` without any `null as unknown` assertions. | ✓        |
| Lazy Getters                    | Replace static references on `BotServices` with lazy accessor properties that throw if accessed prematurely.                                                                  |          |

**User's choice:** Two-Phase Sealed Initialization (`staged_two_phase`)
**Notes:** Eliminates `addons: null as unknown as AddonManager` hack in `src/index.ts`.

---

## Backwards Compatibility Shims & Fallbacks Purge

| Option       | Description                                                                                                                                                                                                                 | Selected |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Strict Purge | Remove any backward compatibility shims, legacy aliases, pass-through re-exports, and silent fallbacks touched by the refactor. Change callers directly; never retain fallback paths (enforcing AGENTS.md Hard Invariants). | ✓        |

**User's choice:** Strict Purge (`remove any backward compar shims or fallbacks asw`)
**Notes:** Enforces AGENTS.md Non-Negotiable Hard Invariant: "No compatibility shims or silent fallbacks. Change callers directly; never keep legacy aliases or fallback paths."

---

## Claude's Discretion

- Choice of specific helper names and interface shapes for registering module admin descriptors inside `@lumi/module-kit`.
- Internal sorting and categorization logic for dynamic admin tabs.

## Deferred Ideas

- Phase 2: Two-tier cache per-namespace TTLs and active timer-based eviction sweeps.
- Phase 3: Synthetic duck-typed interaction shim elimination and `CommandContext` unification.
- Phase 4: Dashboard direct database/Redis access elimination and RPC convergence.
- Phase 5: Audio subsystem voice state reconnect race hardening.
