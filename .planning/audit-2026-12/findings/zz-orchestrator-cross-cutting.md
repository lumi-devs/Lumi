# zz-orchestrator — Cross-cutting mechanical evidence

Author: orchestrator (not a slice agent). These are repo-wide greps that no single
slice could see. Use them to decide *which* duplicated thing becomes canonical.

## Baseline (measured, Dec 8 2026, branch `v2/develop`, clean tree)

| Metric | Value |
| --- | --- |
| TS/Svelte files | src 75, packages 104, modules 207, dashboard 70 |
| LOC | src 12,858 · packages 21,627 · modules 41,455 · dashboard 14,481 |
| Test files | 110 (55 in `tests/unit`, 24 scattered in packages, ~12 in modules, 3 dashboard, 1 load) |
| Baseline `bun run typecheck` | **PASS** (exit 0) |
| `EmbedBuilder` / `embeds:` occurrences | **2** (near-clean already) |
| Card helper call sites | makeCard 95 · makeInfo 80 · makeSuccess 147 · makeError 279 · makeWarning 56 · ephemeralCard 410 |
| `IsComponentsV2` literal sites | 3 (flag must be added inside `@lumi/ui`) |
| `moduleData` direct uses in modules | 5 (modules use scoped `services.data`) |

## Duplication census — same name defined in 3+ files

```
4  setCachedConfig      modules/{community/leveling,logging/logs,roles/voiceroles,utility/tempvc}/config.ts
6  resolveGuild         packages/module-kit, src/core/modules.ts, src/core/rpc/shared.ts,
                        modules/roles/bulkrole/runner.ts, modules/utility/afk/index.ts, modules/utility/tempvc/panel.ts
4  requireGuildId       packages/foundation, packages/module-kit, modules/shared/guards.ts, modules/community/leveling/index.ts
3  isSnowflake          packages/foundation, packages/module-kit, src/admin/panel/roles/shared.ts
3  fetchMember          modules/role-menus/menu/service.ts, modules/shared/roles.ts, modules/shared/security.ts
2  parseDuration        modules/shared/duration.ts, modules/utility/reminders/duration.ts
2  formatDuration       modules/shared/duration.ts, packages/audio/src/format.ts
2  mapWithConcurrency   packages/module-kit/src/helpers.ts, src/core/dataLifecycle.ts
2  hasPermitAccess      packages/module-kit/src/helpers.ts, src/core/access.ts
2  readModuleConfig     modules/shared/security.ts, src/admin/panel/moduleSettings.ts
2  clearConfigCache     (module config.ts copies)
```

**Reading:** `@lumi/foundation` and `@lumi/module-kit` both export `isSnowflake` /
`requireGuildId`; modules repeatedly re-implement `resolveGuild`, `fetchMember`, and an
entire cached-config layer (`setCachedConfig` + `clearConfigCache` + TTL) instead of
calling one SDK function. `src/core` also re-implements `mapWithConcurrency` and
`hasPermitAccess` that module-kit already exports.

## Structural smells (measured)

- **God files**: `modules/utility/tempvc/admin.ts` 1,194 · `modules/role-menus/menu/admin.ts` 1,143 ·
  `packages/db/src/helpers/moduleData.ts` 1,105 · `packages/cache/src/cache.ts` 1,068 ·
  `modules/community/audio/commands.ts` 1,035 · `src/core/modules.ts` 1,018 ·
  `packages/module-runtime/src/loader.ts` 848 · `modules/community/tickets/interactions.ts` 832.
- **Only 6 module `admin.ts` files exist** (3,511 LOC) for 20+ modules → admin UI is
  bimodal: a few modules own 1,000-line panels, the rest have none.
- **Config shape is inconsistent**: `config.ts` ranges 22 LOC (audio) to 301 LOC (leveling);
  4 modules carry a private copy of the same cache layer.
- **Test distribution is wrong**: 55 of 110 tests are in a central `tests/unit` bucket,
  packages have ad-hoc `tests/` dirs, and the riskiest code (permit evaluation, anti-nuke,
  economy ledger, ticket lifecycle) is under-represented relative to UI helpers.
- **Untracked 217 MB `.lumi-audio/nodelink`** — a local Lavalink-alike checkout, gitignored.
  Confirm it is not a runtime dependency of `packages/audio`.

## Questions the synthesis must answer

1. Is `@lumi/foundation` still needed once `module-kit` is canonical? (dup exports above)
2. Should `modules/shared/*` be promoted into `@lumi/module-kit`, or deleted?
3. Does the module SDK (`ModuleServices`) need splitting so a module cannot reach
   `db`/`cache`/`redis` internals?
4. Which package is the best split candidate: `@lumi/db` (5,165) or `@lumi/cache` (1,562)?
