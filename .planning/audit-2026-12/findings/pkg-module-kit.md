# pkg-module-kit — the module SDK is a god-package whose real API is `helpers`, not `data`

Scope: `packages/module-kit/src/*` (data, helpers, index, lock, permissions, testing, types), `packages/module-kit/package.json`, `docs/developers/module-authoring.md`, `docs/developers/module-kit.md`, `packages/db/src/index.ts`, `packages/permits/src/*`, `src/core/access.ts`, `src/core/moduleConfig.ts`, `src/core/commandGuards.ts` | Files: 24 | LOC: 2416 src + 1072 tests

## Summary (max 6 bullets)

- `ModuleServices.helpers: DbHelpers` (`types.ts:131`) is the actual module API: 298 call sites in `modules/`, 65 files, and it hands untrusted addons the entire Prisma-typed DB surface — the addon import ban is cosmetic.
- The documented storage API is a ghost: `services.data` has **1** consumer file, `services.cache` has **0**, `readTypedConfig`/`invalidateTypedConfig` have **0**, `defineListener` has **0**.
- `lock.ts` (309 LOC: `withKeyLock`, `tryKeyLock`, `withTryKeyLock`, `withCoalescedKeyLock`, `claimCooldown`) has **zero** consumers outside the package and its own tests; only `data.ts` uses `withKeyLock` internally.
- Two `hasPermitAccess` implementations with different semantics (core's vs module-kit's), plus two inline copies in `modules/shared/`.
- `testing.ts` defaults `permits.explainPermit → { allowed: true }` and `modules.isEnabled → true`, so permission and enablement regressions are invisible to every unit test in the repo.
- Package boundary is dishonest: 8 workspace packages and `zod` appear in the emitted `.d.ts` but not in `package.json`.

## Findings

### F1 — Remove `helpers` from `ModuleServices`: it leaks `@lumi/db`/Prisma to every module *and* to untrusted addons
- Severity: critical
- Category: security | bloat
- Where: `packages/module-kit/src/types.ts:131`; consumers `modules/**` (298 refs, 65 files); addons `/home/rebiz/opt/workdir/lumi-addons/booster-roles/data.ts:107,184,210,225`; type origin `packages/db/src/index.ts:79-102`
- Problem: `helpers` is `DbHelpers = ReturnType<typeof createDbHelpers>` — `cache, leveling, economy, stats, tickets, roleMenus, roles, security, verification, utility, moderation, audio, moduleData`. Modules are banned from importing `@lumi/db`, but they receive a fully Prisma-typed instance of it, so `modules/**/*.ts` transitively depend on `@prisma/client` types and on one module's repos. Addons get the same object: `booster-roles` calls `services.helpers.moduleData.*`, and nothing stops an addon from calling `helpers.moderation.anonymiseUser`, `helpers.economy.debit`, or `helpers.tickets.*` against any guild. `services.data` — the abstraction built to prevent exactly this (`data.ts`, 379 LOC) — is bypassed by 64 of 65 files.
- Fix: delete `helpers` from `ModuleServices`. Split the package: `@lumi/module-contracts` (types only: `ModuleDefinition`, `CommandDefinition`, `ListenerDefinition`, `TaskDefinition`, `ComponentHandlerDefinition`, `ModuleDataLifecycle`, `ModuleRpcRoute`) and `@lumi/module-kit` (runtime helpers: guards, `safeFetchImage`, `mapWithConcurrency`, `defineModule`). Storage becomes `services.data` only; `moduleData` raw access stays core-internal. Cross-module data access must go through `services.capabilities` (which already exists and has 1 consumer). Every per-domain repo (`leveling`, `economy`, `tickets`, …) moves from `services.helpers.X` to a capability provided by the owning module.
- Effort: L
- Confidence: high
- Dedupe-key: services-helpers-god-object

### F2 — Delete `lock.ts` (309 LOC) and `claimCooldown`: zero consumers outside the package
- Severity: high
- Category: bloat
- Where: `packages/module-kit/src/lock.ts:26` (`withKeyLock`), `:64` (`tryKeyLock`), `:83` (`withTryKeyLock`), `:141` (`withCoalescedKeyLock`), `:253` (`claimCooldown`); only internal use `packages/module-kit/src/data.ts:1`
- Problem: `grep` over `src/`, `modules/`, `apps/` finds **no** import of any of these five symbols outside `packages/module-kit/tests`. Modules take locks directly via `services.helpers.cache.takeLock` (1 site) and shipping their own cooldowns. `docs/developers/module-kit.md:158-162` advertises all five as the blessed concurrency API, and `docs/developers/module-authoring.md:104` even cites a `tryWithLock` that does not exist in any source file. `withCoalescedKeyLock` is also semantically unsafe: joining callers get `existing.pending.promise` while `input`/`fn` are overwritten (`lock.ts:150-157`), so a caller can receive a result computed for a *different* input.
- Fix: delete `lock.ts` and its 226-line test; keep a 20-line private `withLocalMutex` inside `data.ts` for `ScopedDataAccessor.withLock`. If a distributed lock is genuinely needed later, it belongs in `@lumi/cache` next to `CacheFacade.takeLock` (where the only real implementation already lives). Remove the five doc entries and fix `module-authoring.md:104` → do not name a helper that does not exist.
- Effort: S
- Confidence: high
- Dedupe-key: lock-ts-unused

### F3 — Two competing `hasPermitAccess` implementations with different bypass semantics; core's is canonical
- Severity: high
- Category: coherence | security
- Where: `packages/module-kit/src/helpers.ts:149-183`; canonical `src/core/access.ts:26-47`; inline duplicates `modules/shared/security.ts:118-140`, `modules/shared/roles.ts:140-155`
- Problem: Four code paths evaluate permits, with three behavioural differences. (a) module-kit always sends `managerBypass: !enforcePermits` (`helpers.ts:169`); core only sends `managerBypass: false` when enforcing (`access.ts:38`) and relies on the repo default otherwise. (b) module-kit builds role ids via `extractMemberRoleIds` (`helpers.ts:121`) which returns `[]` for any member shape it doesn't recognise instead of throwing, and never strips the `@everyone` role id the way core's `roleIdsFrom` does (`access.ts:60,65`). (c) module-kit swallows evaluation errors and returns `false` (`helpers.ts:174-182`) with only a `logger.warn?` — a permit outage silently degrades to "deny" in modules but "deny with a legible error" in core. 10 module call sites use the module-kit variant.
- Fix: keep `src/core/access.ts` as the single evaluator, move `permitEnforcementEnabled`/`hasPermitAccess`/`roleIdsFrom` into `@lumi/permits` so both `src/` and `modules/` import from one place, and delete `helpers.ts:121-183` plus `modules/shared/security.ts:118-140` and `modules/shared/roles.ts:140-155`.
- Effort: M
- Confidence: high
- Dedupe-key: permit-evaluator-dup

### F4 — `services.data` (379 LOC) is used by one file while raw `helpers` is used by 65: pick one storage API
- Severity: medium
- Category: bloat | coherence
- Where: `packages/module-kit/src/data.ts:48-60,209-379`; only consumers `modules/community/audio/player.ts:313,483`; `services.cache` 0 module consumers
- Problem: `ScopedDataStore` is the centrepiece of `docs/developers/module-kit.md` and `module-authoring.md:52`, with `guild/user/member/channel/role/global/custom/defineSchema` scopes, `getMany`, `incrBounded`, `takeIf`, `withLock`. Real usage is two `.global()` calls in the audio player; the only other entry point in the repo is `src/core` wiring. Meanwhile `services.cache`, `services.paths`, `services.modlog`, `services.ui` have zero module consumers too — the SDK documents a storage/cache story nobody adopted, which is why 65 files reach into `helpers` (F1). This is the single biggest source of module-level DB/cache drift in the codebase.
- Fix: after F1 lands, `services.data` is the *only* storage surface — then `audio/player.ts` is the acceptance test and every `helpers.moduleData` call in addons migrates to `data`. Delete `TypedDataStore`/`createTypedStore` if `defineSchema` has no adopter after migration (currently 3 refs, all in `data.ts` + tests). Delete `services.cache` from `ModuleServices` (`namespaces` are a core concern; 0 consumers).
- Effort: L
- Confidence: high
- Dedupe-key: scoped-data-ghost-api

### F5 — `createScopedDataStore` accepts two constructor shapes and silently downgrades to a local-only lock
- Severity: medium
- Category: bug | bloat
- Where: `packages/module-kit/src/data.ts:212` (`options?: ScopedDataOptions | ModuleServices`), `:214` (`isModuleServices`), `:352` (`services as ModuleServices`)
- Problem: The constructor runtime-sniffs its argument with `"helpers" in value`, then casts the possibly-`undefined` result to `ModuleServices`. When `services` is absent, `withKeyLock` short-circuits at `lock.ts:35` (`services?.helpers?.cache?.distributed`) and `withLock` becomes a **process-local** mutex with no indication to the caller — a silent fallback (hard rule 4) that produces cross-replica data races in exactly the multi-step mutations `defineSchema().update()` is meant to protect.
- Fix: single signature `createScopedDataStore(helper, moduleName, services: ModuleServices)` — `services` required; drop `ScopedDataOptions`, `ScopedDataLockFn`, `isModuleServices`, and the cast. If `distributed` is false, log once at construction instead of degrading per call.
- Effort: S
- Confidence: high
- Dedupe-key: scoped-data-optional-services

### F6 — Test mocks default to *allow everything*, so auth and enablement bugs cannot fail a test
- Severity: medium
- Category: test | security
- Where: `packages/module-kit/src/testing.ts:618-621` (`explainPermit: async () => ({ allowed: true })`), `:595-598` (`isEnabled: () => true`), `:624` (`ui: {} as typeof Ui`), `:625` (`scheduler: {} as DistributedScheduler`), `:545-549` (`helpers` force-cast to `DbHelpers`)
- Problem: A test that forgets to override `permits` gets "allowed" for *every* node, and one that forgets `modules` gets "enabled" in *every* guild — the two most security-relevant branches in the SDK are untestable-by-omission. `ui: {}` and `scheduler: {}` throw `TypeError: x is not a function` at the call site instead of at construction, and because the mock is cast through `unknown`, `services.helpers.tickets.findX` is `undefined` at runtime with no type error. Production-faithful default for an untrusted-input gate is "deny", not "allow".
- Fix: `permits.explainPermit` default → `({ allowed: false, reason: "mock: no permit override" })`; `modules.isEnabled` → `false` unless overridden; make `ui`/`scheduler`/`helpers` proxies that throw `` `ui.makeCard not stubbed` `` on any property access; add `createMockModuleServices({ permits: { explainPermit: () => ({allowed:true}) } })` to the existing tests so they opt in explicitly. Add the missing tests this exposes: a command whose `requiredPermit` is denied, and a module disabled in a guild.
- Effort: M
- Confidence: high
- Dedupe-key: mock-default-allow

### F7 — `findMissingPermissions` ignores the Administrator flag and denies valid commands
- Severity: medium
- Category: bug
- Where: `packages/module-kit/src/permissions.ts:22-38` (loop at `:32-36`); consumer `src/core/commandGuards.ts:252,266`
- Problem: `held.has(bit)` is a raw bitfield test; discord.js does not expand `Administrator` into the other flags. A bot (or member) holding `Administrator` therefore reports `missing = ["Manage Messages", …]` and `commandGuards` rejects the command. A `null`/`undefined` `held` returns the full missing list, which is correct, but the admin case is a real false denial.
- Fix: early-return `[]` when `held?.has(PermissionsBitField.Flags.Administrator)` (plus keep the `requiredBits === 0n` short-circuit). Add a test: `findMissingPermissions([ManageMessages], adminOnlyBitfield)` → `[]`.
- Effort: S
- Confidence: medium
- Dedupe-key: find-missing-perms-admin

### F8 — Two `canManageRole` implementations in the SDK with different result shapes
- Severity: medium
- Category: coherence
- Where: `packages/module-kit/src/helpers.ts:258-285` → `{ok: boolean; reason?: string}`; `modules/shared/roles.ts:157-190` → `{allowed: true} | {allowed: false; reason: string}` (plus `canBotManageGuildRole` / `canActorManageGuildRole` around it); `docs/developers/module-authoring.md:100` tells authors to use *both*
- Problem: Same predicate, two names, two discriminants (`ok` vs `allowed`), one with an optional reason and one with a required reason. `module-kit` additionally requires `ManageRoles` on the bot; `modules/shared` does not, so the two disagree for a bot with `Administrator` (see F7). `canManageMember` (`helpers.ts:224`) has no shared equivalent at all, so moderation sites re-derive hierarchy checks inline.
- Fix: one implementation in the kit: `canManageRole(guild, role, { me, actor? }) → { ok: true } | { ok: false; reason: string }` (non-optional reason), and `canManageMember` implemented in terms of it. Delete `modules/shared/roles.ts:157-190` and make `canBotManageGuildRole`/`canActorManageGuildRole` thin aliases or remove them. Update `module-authoring.md:100`.
- Effort: M
- Confidence: high
- Dedupe-key: canmanage-role-dup

### F9 — `ModuleServices` carries five members with ≤2 consumers, and two config APIs over one map
- Severity: low
- Category: bloat
- Where: `packages/module-kit/src/types.ts:122` (`discord`, 1 use repo-wide), `:126` (`ui`, 0), `:133` (`cache`, 0 in modules), `:135` (`paths`, 0), `:137` (`modlog`, 0), `:134` (`invalidation`, 2); `:124` `config` vs `:125` `moduleConfig`; `src/core/moduleConfig.ts:22` (`_moduleName` ignored)
- Problem: `ui` and `discord` duplicate direct imports that modules already do (`import { makeCard } from "@lumi/ui"`, `PermissionFlagsBits` from discord.js) — two ways to render a card is a Components-V2 consistency hazard. `moduleConfig.read(guildId, moduleName, key)` discards `moduleName` (`src/core/moduleConfig.ts:22`), so the "per-module config" interface is a rename of `config.get` with a phantom tenant argument; both are uncached, which is why `readTypedConfig` (cached) exists and is unused.
- Fix: delete `discord`, `ui`, `cache`, `paths`, `modlog`, `invalidation` from `ModuleServices` (keep them on core-internal service containers). Collapse `config`+`moduleConfig` into one `config` interface; make it take `(guildId, key)` since the store is flat, and add cache+coalescing inside `createModuleConfigService` so modules stop hand-rolling it.
- Effort: M
- Confidence: high
- Dedupe-key: services-member-dead

### F10 — Dead exports and dead docs: an SDK surface with no production consumer
- Severity: low
- Category: docs | bloat
- Where: `helpers.ts:74` `readTypedConfig`, `:111` `invalidateTypedConfig`, `:382` `defineListener`, `:372` `TypedListenerDefinition`; `types.ts:144-154` `CommandData`/`CommandDataStub`; docs `docs/developers/module-kit.md:96,130,153,158-162`, `docs/developers/module-authoring.md:64-65,104`
- Problem: `readTypedConfig`, `invalidateTypedConfig`, `defineListener`, `TypedListenerDefinition`, `CommandData`, `CommandDataStub`, `PermitInteractionLike`, `ReadTypedConfigOptions`, `PermissionChecker`, `LockRelease`, `TryKeyLockResult`, `CooldownClaimResult`, `KeyLockOptions`, `ScopedDataLockFn`, `ModuleRpcService`, `TypedDataStore` have zero consumers outside `packages/module-kit`. The docs describe them all as available API, and `module-authoring.md:64-65` documents commands as `{ name, description, execute }` while `CommandDefinition` requires `data:` — a new module author following the guide writes code that does not typecheck. `module-authoring.md:104` names `tryWithLock`, which exists nowhere.
- Fix: delete `readTypedConfig`/`invalidateTypedConfig`/`defineListener`/`TypedListenerDefinition`/`CommandData`/`CommandDataStub` and their doc entries; re-export the remaining internal-only types as non-exported local types; rewrite the command example in `module-authoring.md` against `CommandDefinition.data`; replace `tryWithLock` with the real (post-F2) locking story.
- Effort: S
- Confidence: high
- Dedupe-key: module-kit-dead-exports

### F11 — `package.json` hides 8 workspace dependencies and `zod` behind type-only imports
- Severity: low
- Category: bloat
- Where: `packages/module-kit/package.json:16-22` vs `packages/module-kit/src/types.ts:1-22`, `testing.ts:1-14`, `index.ts:1-24`, `helpers.ts:12`
- Problem: The package declares only `discord.js` (+ dev-only `zod`) yet its emitted `.d.ts` re-exports `@lumi/cache`, `@lumi/db`, `@lumi/foundation`, `@lumi/observability`, `@lumi/permits`, `@lumi/scheduler`, `@lumi/ui`, `@lumi/module-runtime` types and exposes `ZodType` in a public signature (`readTypedConfig`). Nothing in the build graph enforces that these exist or in what order, so a split package (F1) cannot be published or typechecked in isolation, and any module using `readTypedConfig` needs `zod` it never declares.
- Fix: declare the seven workspace packages as `dependencies` and `zod` as a real dependency (or `peerDependencies`); after F1 splits contracts from runtime, `@lumi/module-contracts` has zero runtime deps and `@lumi/module-kit` keeps only `discord.js` + `zod`. Delete `readTypedConfig` (F10) and `zod` drops out entirely.
- Effort: S
- Confidence: high
- Dedupe-key: module-kit-manifest

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `packages/module-kit/src/lock.ts` (309 LOC) | 0 consumers outside package; 3 of 4 locks unused even internally; `withCoalescedKeyLock` shares results across differing inputs | low — keep a private local mutex in `data.ts` |
| `packages/module-kit/tests/lock.test.ts` (226 LOC) | tests only dead code | low |
| `helpers.ts:74-119` `readTypedConfig` + `invalidateTypedConfig` | 0 production consumers; also the only `zod` dep | low |
| `helpers.ts:372-386` `defineListener` + `TypedListenerDefinition` | 0 consumers; modules hand-write `ListenerDefinition` | low |
| `helpers.ts:121-183` (`extractMemberRoleIds`, `hasPermitAccess`, `PermitInteractionLike`) | duplicate of `src/core/access.ts` with divergent bypass semantics | low after F3 |
| `types.ts:122,126,133,135,137,134` (`discord`, `ui`, `cache`, `paths`, `modlog`, `invalidation`) | 0–2 repo-wide consumers; `ui`/`discord` duplicate direct imports | medium — verify `src/core/modules.ts` wiring |
| `types.ts:144-154` `CommandData`/`CommandDataStub` | 0 consumers; `data: SlashCommandBuilder` is what everyone uses | low |
| `data.ts:139-154` `ScopedDataOptions`/`ScopedDataLockFn`/`isModuleServices` | dual constructor shape + silent local-only lock | low after F5 |
| `data.ts:30-46` `TypedDataStore`/`createTypedStore` | 3 refs, all internal/tests; no adopter after F4 migration | medium — confirm with `defineSchema` users |
| `testing.ts:25-33` `MockModuleDataHelper` public export | package-internal mock detail | low |
| `permissions.ts` `PermissionChecker` export | single internal param type | low |

## Do-not-touch

- `safeFetchImage` (`helpers.ts:675-723`, incl. `isBlockedIpv4/6`, `parseIpv6Words`, `pinnedRequest`): a genuinely careful DNS-pinned, redirect-revalidating SSRF guard with 17 consumers. The IPv6-mapped/NAT64/6to4 blocklist is deliberate — do not "simplify" it onto `fetch()`.
- `data.ts:144-146` `encodeSegments` (length-prefixed segments): prevents `namespace:a:b` collisions in `custom()`. Keep if `data` survives.
- `withKeyLock`'s ordering (local mutex *then* distributed lock, release in `finally`, `LocalLocks` cleanup guarded by identity check at `lock.ts:16`): correct as written; only its reach is the problem.
- `findMissingPermissions`' dedupe-by-bit loop (`permissions.ts:7-16`): needed because `PermissionFlagsBits` has aliased bit values.
- Optional `ModuleServices` members (`data?`, `cache?`, …): intentional so the loader can stage capabilities; the finding is *which* members exist, not that they are optional.
- `mock` `incrBounded` returning `{ ok: false, value: base }` on bound violation (`testing.ts:121-126`): matches the "never overshoots" real contract.

## Long tail

- `testing.ts:607` mock `client.guilds.cache` is a plain `Map`, not a discord.js `Collection` — `.first()`/`.filter()`/`.some()` used by real module code will throw in tests.
- `index.ts:79-81` `defineModule` is an identity function (58 call sites) that validates nothing; `manifest.json` already validates name/version, so the wrapper buys only inference.
- `testing.ts:552-575` mock `config.get` returns `undefined` for a missing key while `ConfigService` consumers test `=== true`/`typeof === "function"`; `modules/shared/roles.ts:74` and `tempvc/config.ts:124` use the latter as a feature probe — a mock can silently take a different branch than production.
- `types.ts:92` `ModuleModlogService.createCase` returns `Promise<ModlogCaseRecord | null>`; 0 module consumers, and `modlog` is unused, so the whole case-type registry is speculative.
- `helpers.ts:189-218` `resolveGuild`/`resolveMember`/`resolveBotMember` each swallow fetch errors to `null` (9/7/4 uses) — deliberate availability tradeoff, but callers cannot distinguish "not found" from "Discord 500".
