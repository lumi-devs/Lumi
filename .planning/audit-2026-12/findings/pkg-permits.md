# pkg-permits — Permit evaluation, node registration, and the nine access checks

Scope: `packages/permits/src/*`, `packages/permits/tests/*`, `src/core/access.ts`, `src/core/permitNodes.ts`, `src/core/commandGuards.ts`, `src/admin/{commands,panel}/permit/**`, all `explainPermit`/`hasPermitAccess` consumers in `modules/`, `docs/developers/permits-and-rpc.md`, `agents/architecture/permissions.md` | Files: 31 | LOC: 1733 src + 805 tests

## Summary (max 6 bullets)

- The package is ~40% dead: `transfer.ts` (import/export) and `audit.ts` have **zero production callers** — only their own tests.
- Access control is implemented **9 times** across core/modules with **divergent semantics**; 5 copies ignore `enforcePermits`, so `enforcePermits: true` is silently bypassed by any `ManageGuild` admin.
- Guild admins can self-grant the `security.*` whitelist scopes (anti-nuke/automod bypass) and the `Trusted Admin` builtin: only the `*` node is bot-owner gated.
- **Zero caching**: every single permit check is `config.get` + 1 Redis `GET` + 1 `permit.findMany`; commands with `requiresAdmin` + `requiredPermit` pay it twice.
- Node registration is *not* centralized: `mod.nick`, `tempvc.admin`, `tickets.admin` are checked at runtime but never registered, so they never appear in the `/permit` catalog.
- Tests are decorative: the "expiry" test re-implements the comparison instead of calling `isPermitValid`; deny/allow precedence and quarantine are untested.

## Findings

### F1 — Delete the import/export subsystem entirely
- Severity: high
- Category: bloat
- Where: `packages/permits/src/transfer.ts:1-439`, `packages/permits/src/repository.ts:614-624`, `packages/permits/tests/import-hardening.test.ts:1-204`, `packages/permits/src/types.ts:26-30` (index exports), `docs/developers/permits-and-rpc.md` §Transfer
- Problem: `exportPermits`/`importPermits` have no caller anywhere in `src/`, `modules/`, `apps/`, or the RPC routes — only `repository.ts` wrappers and `import-hardening.test.ts`. 439 LOC of untrusted-input validation + 204 LOC of tests + a documented "feature" that does not exist in any UI.
- Fix: Delete `transfer.ts`, `import-hardening.test.ts`, `PermitRepository.exportPermits`/`importPermits`, the `PermitExportData`/`PermitImportOptions`/`PermitImportResult` type re-exports, and the docs section. Keep `PermitImportOptions` nowhere. This also drops the `@lumi/foundation` dependency (only used by `transfer.ts`).
- Effort: S
- Confidence: high
- Dedupe-key: permits-transfer-dead

### F2 — Delete the dead audit surface and the dead wrapper APIs
- Severity: medium
- Category: bloat
- Where: `packages/permits/src/audit.ts:1-63`, `packages/permits/src/repository.ts:601-612`, `packages/permits/src/evaluator.ts:304-333`
- Problem: `createAuditLog` is only called from the dead `transfer.ts`; `getAuditLogs` is called from nowhere at all; `PermitRepository.createAuditLog`/`getAuditLogs` have no consumers. `PermitResolver` (a class wrapping two free functions) and `isGuildOwner` are referenced **only by their own tests**; `hasGrantNode` (repository.ts:431) likewise has no production caller.
- Fix: Delete `audit.ts` + its type exports, `createAuditLog`/`getAuditLogs` methods, `PermitResolver`, `isGuildOwner`, `hasGrantNode`. `hasGrantNode` is the only one with any rationale (docs claim it distinguishes an Extra-Owner grant from a manager) — if the Explain UI needs that, it already gets it from `explainPermitNodes` rows, so still delete. Remove the corresponding tests.
- Effort: S
- Confidence: high
- Dedupe-key: permits-dead-exports

### F3 — Collapse nine permission-check implementations into one; five of them ignore `enforcePermits`
- Severity: high
- Category: security
- Where: `packages/module-kit/src/helpers.ts:149-180`, `src/core/access.ts:26-47`, `src/core/access.ts:69-80`, `modules/community/tickets/access.ts:37-60`, `modules/community/stats/commands.ts:193-210`, `modules/moderation/mod/helpers.ts:170-190`, `modules/shared/roles.ts:95-156`, `modules/shared/security.ts:120-150`, `modules/role-menus/menu/commands/shared.ts:32-60`, `modules/utility/nick/index.ts:51-70`, `modules/utility/tempvc/access.ts:12-48`
- Problem: Eleven call sites hand-roll "get enforcePermits, build roleIds, call explainPermit, swallow errors". They disagree: `tickets`, `stats`, `nick`, `role-menus`, and the admin Explain sheet never pass `managerBypass: false`, so with `enforcePermits: true` a `ManageGuild` admin still passes permit checks there. `role-menus/shared.ts:35-41` additionally hardcodes its own `ManageGuild || Administrator` short-circuit *before* consulting permits — that is the entire permit system bypassed. `core/access.ts` and `module-kit` also disagree (`managerBypass: enforcePermits ? false : undefined` vs `!enforcePermits`) and `module-kit` never forwards `memberPermissions`.
- Fix: Make `packages/module-kit/src/helpers.ts:hasPermitAccess` **canonical** (modules cannot import core; this is the only viable single home). It must accept `memberPermissions`, resolve `enforcePermits` internally, and be the only place that catches errors. `src/core/access.ts` must delegate to the same evaluator (it already does) and keep only `permitEnforcementEnabled`/`roleIdsFrom`/`hasAdminAccess` helpers. Delete `tickets/access.ts:hasPermit`, `stats:canViewStats`, `mod/helpers.ts:canRunModPermit`, `roles.ts:hasRolePermit`, `security.ts:hasPermit`, `role-menus/shared.ts:canManage`, `nick:hasNickPermit`, `tempvc:canUseTempVcAdmin` and replace each with one `hasPermitAccess(services, interaction, node)` call. Remove the hardcoded ManageGuild short-circuits.
- Effort: L
- Confidence: high
- Dedupe-key: permit-check-duplication

### F4 — Guild admins can self-grant the anti-nuke whitelist
- Severity: high
- Category: security
- Where: `src/admin/commands/permit/create.ts:42-80`, `src/admin/panel/permit/editDialog.ts:140-170`, `src/admin/panel/permit/host.ts:59`, `src/admin/panel/permit/assignActions.ts:130-140`
- Problem: `*` is bot-owner gated, but `whitelistScopes` are not: `/permit create ... scopes:security.total` (and the edit dialog) accept `security.total|antinuke|automod` from any `ManageGuild` user, and `assignPermit` has no bot-owner gate for anything except the `*` permit (`canManageExtraOwnerPermit`). So a guild admin can mint or self-assign a permit carrying `security.total` and become invisible to antinuke/automod. The builtin `Trusted Admin` (which ships `security.*`) is likewise assignable by any admin — the asymmetry with `Extra Owner` proves the intent was bot-owner-only.
- Fix: Gate any permit whose `nodes` contain `*` **or** whose `whitelistScopes` is non-empty behind `isBotOwner`, in one shared predicate used by `create.ts`, `createActions.ts`, `editDialog.ts`, and `assignActions.ts` — and duplicate that predicate inside `PermitRepository` (see F5). Do not allow self-assignment at all: an admin must already hold the permit (or be guild owner) to assign it.
- Effort: M
- Confidence: medium
- Dedupe-key: permits-whitelist-escalation

### F5 — Authorization lives in the UI layer; the repository accepts `*` nodes and cross-guild ids
- Severity: medium
- Category: security
- Where: `packages/permits/src/repository.ts:91-152` (`createPermit`), `:154-198` (`updatePermit`), `:200-213` (`deletePermit`), `:215-251` (`movePermit`), `:280-300` (`unassignPermit`), `:53-88` (`getPermit`, `listPermits`)
- Problem: `createPermit`/`updatePermit` happily persist `nodes: ["*"]` or any whitelist scope; every guard lives in Discord command/panel handlers. `deletePermit`, `updatePermit`, `movePermit`, `unassignPermit` take a bare `permitId` with **no `guildId`**, while `getPermit`/`listPermits` are guild-scoped — the first RPC/dashboard write route added will be a cross-tenant write primitive. `updatePermit` even re-fetches by global id to check `builtin`.
- Fix: Move authorization into the domain: add `guildId` to every mutating method and scope via `where: { id, guildId }`; reject `*` and non-empty `whitelistScopes` unless an explicit `privileged: true` flag is passed by a caller that has already proven bot ownership. `deletePermit`/`updatePermit` should drop the pre-`findUnique` (use `updateMany`/`deleteMany` scoped and check `count`).
- Effort: M
- Confidence: high
- Dedupe-key: permits-no-guild-scope

### F6 — Manager bypass silently depends on the discord.js member cache, contradicting the docs
- Severity: medium
- Category: bug
- Where: `packages/permits/src/evaluator.ts:208-216`, `packages/module-kit/src/helpers.ts:159-175`, `docs/developers/permits-and-rpc.md` ("respecting … memberPermissions even when members are not in Discord.js cache")
- Problem: `privilegedResult` resolves permissions as `options.memberPermissions ?? client?.guilds.cache.get(guildId)?.members.cache.get(userId)?.permissions`. `module-kit:hasPermitAccess` never passes `memberPermissions`, so for an uncached member (post-restart, large guild, DM-registered component) the admin bypass silently disappears and administrators are denied. The docs explicitly promise the opposite.
- Fix: Require `memberPermissions` in `EvaluatePermitOptions` (it is already computed from `interaction.memberPermissions` at every call site) and delete the `client` cache fallback plus the `client?: Client` parameter threaded through `evaluatePermit`/`explainPermit`/`PermitContainer`.
- Effort: M
- Confidence: high
- Dedupe-key: permit-manager-cache-fallback

### F7 — No permit cache at all: 3 round-trips per check, and 2 chain fetches per guarded command
- Severity: medium
- Category: perf
- Where: `packages/permits/src/repository.ts:302-429`, `src/core/commandGuards.ts:168-227`, `src/core/commandGuards.ts:97-125`, `modules/shared/security.ts:120-150`
- Problem: `getPermitChain` is one `permit.findMany` with a nested `assignments` select plus one Redis `GET` for quarantine; nothing is cached, so a hot command interaction costs `config.get` + Redis `GET` + DB query, and a command with both `requiresAdmin` and `requiredPermit` runs the chain **twice** (`hasAdminAccess` → `hasPermitAccess("admin.*")`, then `hasPermitAccess(command.requiredPermit)`). `security.ts:hasPermit` runs it a third time via `hasWhitelistScope` whenever the node check fails — on the antinuke path. `ownerIds()` also re-parses `OWNER_IDS` on every call (`evaluator.ts:23-30`).
- Fix: Cache the bucket map per `(guildId, userId|roleIds|channelId)` in a `NamespacedCache` with a ~30-60s TTL and a revision counter, and invalidate explicitly in the seven mutation methods (`createPermit`, `updatePermit`, `deletePermit`, `movePermit`, `assignPermit`, `unassignPermit`, `seedBuiltinPermits`). Evaluate all nodes for a check in one pass instead of re-fetching per node. Hoist `ownerIds()` to a value computed once at `setApplicationOwnerIds`.
- Effort: M
- Confidence: high
- Dedupe-key: permits-no-cache

### F8 — Node strings are magic strings; three checked nodes are never registered
- Severity: medium
- Category: coherence
- Where: `src/core/permitNodes.ts:19-51`, `modules/utility/nick/index.ts:62` (`"mod.nick"`), `modules/utility/tempvc/access.ts:40` (`"tempvc.admin"`), `modules/community/tickets/access.ts:114` (`"tickets.admin"`), `src/core/access.ts:79` (`"admin.*"`), `src/admin/panel/permit/host.ts` / `createActions.ts`
- Problem: `collectPermitNodes` only scans `ModuleDefinition.permitNodes` (exactly **one** module declares it: `modules/community/stats/index.ts:70`) and `command.requiredPermit`. Nodes that are only checked imperatively — `mod.nick`, `tempvc.admin`, `tickets.admin` — therefore never appear in `permitNodeCatalog`, so a fresh guild's `/permit` autocomplete cannot offer them and they can only be granted by free-typing. Every hardcoded literal: `admin.*` (core/access.ts:79, constants.ts:27), `admin.config` ×10, `mod.{ban,unban,kick,case,lock,lockdown,note,purge,quarantine,timeout,vcmute,warn,nick}`, `tickets.{manage,admin}`, `stats.view`, `rolemenu.manage`, `roles.{autorole,bulkrole,voiceroles}`, `tempvc.admin`, `security.{total,antinuke,automod,bypass}`, `automod.bypass`, `security.automod.bypass`.
- Fix: Require every module to declare its nodes (add `permitNodes` to nick/tempvc/tickets and make a lint/test assert that every literal passed to `explainPermit`/`hasPermitAccess` exists in `collectPermitNodes`). Move `admin.*`/`GlobalPermitNamespace` constants into `@lumi/permits` and import them instead of literals.
- Effort: M
- Confidence: high
- Dedupe-key: permit-nodes-unregistered

### F9 — Two parallel whitelist-scope implementations with inconsistent names
- Severity: medium
- Category: coherence
- Where: `packages/permits/src/constants.ts:61-75` (`matchesWhitelistScope`), `modules/shared/security.ts:159-170` (`whitelistScopeForNode`), `modules/security/automod/index.ts:347`
- Problem: Scope matching exists twice. `constants.ts` maps a granted `security.total` to `security.*` **and** `automod.*`; `security.ts` maps node names to scopes with its own table (`security.antinuke.bypass`→`security.antinuke`, `automod.bypass`/`security.automod.bypass`→`security.automod`, `security.bypass`→`security.total`). Node names in the wild are `security.total`, `security.bypass`, `security.automod`, `automod.bypass`, `security.automod.bypass` — five spellings for three concepts, and `security.antinuke` has no `security.antinuke.*` wildcard support at all.
- Fix: One table in `@lumi/permits`: `NodeAliases: Record<node, WhitelistScope>`, plus a single `resolveWhitelistScope(node)`. Delete `whitelistScopeForNode` from `modules/shared/security.ts` and standardise on `security.<system>` nodes everywhere (drop the `automod.bypass` bare alias). `hasPermit` then does `explainPermit || hasWhitelistScope(resolveWhitelistScope(node))`.
- Effort: M
- Confidence: high
- Dedupe-key: whitelist-scope-duplication

### F10 — Malformed `schedule`/`conditions` fail **open**
- Severity: medium
- Category: bug
- Where: `packages/permits/src/evaluator.ts:172-184`, `packages/permits/src/repository.ts:380-398`, `packages/permits/src/types.ts:16-18`
- Problem: `schedule` is a Prisma `Json` column typed `unknown`; `isPermitValid` only enforces it when `typeof schedule === "string"`, so `{"cron":"0 9 * * 1"}` or `[]` silently means "always valid". Likewise a `conditions` value that is an array or a string is `continue`d (permit skipped — fail closed) but an object with typo'd keys (`timeWindows`, `day`) passes `matchesConditions` unchanged and grants unconditionally. Nothing validates on write: `createPermit`/`updatePermit` accept `Prisma.InputJsonValue` verbatim.
- Fix: Type `schedule` as `string | null` (migration: reject non-string) and validate `PermitConditions` with an explicit parser in `createPermit`/`updatePermit`/`updatePermit`-equivalent; throw on unknown keys. Replace the `typeof … === "string"` guard with `if (schedule != null && !isValidSchedule(schedule)) return false`.
- Effort: S
- Confidence: high
- Dedupe-key: permit-schedule-fail-open

### F11 — `seedBuiltinPermits` swallows every error and only runs on guildCreate
- Severity: low
- Category: bug
- Where: `packages/permits/src/repository.ts:533-599` (`.catch(() => undefined)` at :565 and :579), `src/core/guildSync.ts:41`
- Problem: A failed renumber transaction or builtin update is discarded, so seeding can half-complete: the permit exists with `builtin: false` and is then editable/deletable/reorderable by any admin, silently losing the "Extra Owner is protected" guarantee. It is also only invoked from `guildCreate`, so a guild never re-seeded after a new builtin is added.
- Fix: Drop the two `.catch(() => undefined)` and let `guildSync` log/alert (it already wraps in try/catch). Make seeding idempotent and also run it lazily on first permit-panel open (or via a startup sweep), asserting the `builtin` flag in the same upsert.
- Effort: S
- Confidence: high
- Dedupe-key: seed-builtins-swallow

### F12 — The evaluator's core logic is effectively untested and the mock always allows
- Severity: medium
- Category: test
- Where: `packages/permits/tests/evaluator.test.ts:82-104`, `packages/permits/tests/evaluator.test.ts:110-115`, `packages/module-kit/src/testing.ts:620`
- Problem: The "Expiry Logic" block tests `past < new Date()` — it never calls `isPermitValid`. "PermitResolver" asserts `expect(resolver).toBeInstanceOf(PermitResolver)`. There is no test for `matchesConditions` (channel/role/notRole/timeWindow/day), `evaluatePermitWithChain` deny-before-grant and first-decisive-tier precedence, the quarantine branch, `buildPermitChain` ordering, or wildcard-vs-`*` on `security.*`. `createMockModuleServices` returns `explainPermit: async () => ({ allowed: true })`, so every module test that gates on permits passes unconditionally.
- Fix: Replace the fake expiry block with table-driven `isPermitValid`/`matchesConditions` cases; add `evaluatePermitWithChain` cases for (user grant + role deny → allow), (role grant + user deny → deny), (quarantine → manager allow but custom pass), and `*` matching `security.total`. Make the mock permission-aware (`allowed` configurable per node) so permission regressions fail tests.
- Effort: M
- Confidence: high
- Dedupe-key: permits-evaluator-untested

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `packages/permits/src/transfer.ts` (439 LOC) | No production caller; tests only | low — also delete `import-hardening.test.ts` and the docs section |
| `packages/permits/tests/import-hardening.test.ts` (204 LOC) | Tests dead code | low |
| `packages/permits/src/audit.ts` (63 LOC) + `PermitRepository.createAuditLog/getAuditLogs` | Only reachable from dead `transfer.ts`; no caller | low — leave the `AuditLog` table alone |
| `packages/permits/src/evaluator.ts:304-333` (`isGuildOwner`, `PermitResolver`) | Tests-only; duplicates the inline owner check | low |
| `packages/permits/src/repository.ts:431-459` (`hasGrantNode`) | No production caller; duplicates `evaluatePermit` | low |
| `packages/permits/package.json` `./evaluator`, `./repository` subpath exports | Zero importers of `@lumi/permits/*` | low |
| `@lumi/foundation` dep in `packages/permits/package.json` | Only imported by dead `transfer.ts` | low |
| `packages/permits/src/types.ts:26-30` (`PermitExportData`/`PermitImport*` exports) | Belong to dead subsystem | low |
| `modules/shared/roles.ts:119-156`, `modules/shared/security.ts:120-150`, `modules/moderation/mod/helpers.ts:170-190`, `modules/community/tickets/access.ts:37-60`, `modules/community/stats/commands.ts:193-210`, `modules/role-menus/menu/commands/shared.ts:32-60`, `modules/utility/nick/index.ts:51-70`, `modules/utility/tempvc/access.ts:12-48` | Each is a divergent re-implementation of `hasPermitAccess` | medium — must migrate to the module-kit helper first (F3) |

## Do-not-touch

- Deny-before-grant *inside* one bucket (`evaluator.ts:81-87`) and first-decisive-tier-wins across the user→channel→role chain: matches the documented contract and v1 behaviour; do not switch to global deny-precedence without a product decision.
- Quarantine suspending only custom tiers while owner/manager still pass (`evaluator.ts:262-276`) is intentional.
- `updatePermit`/`deletePermit`/`movePermit` refusing `builtin: true`, and builtins accepting `USER`-only assignments: correct and load-bearing.
- `evaluateNodeMatch` allowing `mod.*` to match `mod` itself, and not matching `modular.ban`: covered by tests and intentional.
- Import's `allowOwnerNodes` *defence* is sound (`transfer.ts:233`) — it is only redundant because nothing imports.
