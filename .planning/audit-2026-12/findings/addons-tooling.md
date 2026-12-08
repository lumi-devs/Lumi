# addons-tooling — lumi-addons repo scaffolding, manifests, validation & CI
Scope: `lumi-addons/{package.json,tsconfig.json,biome.json,flake.nix,scripts/*,.github/**,.lumi symlinks,*/manifest.json}` + read-only cross-check of `*/config.ts`,`*/data.ts`,`*/ui.ts`,`*/tests/*` and `lumi-v2/packages/module-runtime/src/manifest.ts` | Files: 34 read, 111 `.ts` scanned | LOC: 23,026 addon LOC (+~340 in `scripts/`)

## Summary (max 6 bullets)
- Gates are real and green *right now*: `validate` 11/11, `tsc --noEmit` exit 0, `bun test` 362 pass/0 fail, and `.github/workflows/ci.yml` runs all four on `v2/addons`; "nothing runs" is **not** the headline. The headline is that two of the four gates validate the wrong thing.
- `scripts/validate.ts:49-125` hand-reimplements the core manifest schema instead of importing `ModuleManifestSchema` (all 11 manifests *do* parse against the real core schema — verified by running it), so the local gate is strictly weaker and already drifts on `configFields.type`, `displayName` length, `configKey`/`entry` regexes and `dependencies`.
- `scripts/create.ts` scaffolds addons that violate the repo's own invariants (`content:`+`ephemeral` replies, no card, category `Add-ons`, `version 1.0.0`, `configFields[].name/defaultValue`), and `validate` happily passes the result.
- `tsconfig.json:29-38` *maps every banned package* (`@lumi/db`, `@lumi/redis`, `@lumi/cache`, `@lumi/module-runtime`, `@lumi/downloader`, `@lumi/scheduler`, `@lumi/permits`, `@lumi/observability`), so a banned import typechecks; only Biome's `noRestrictedImports` catches it (proved by probe).
- The biggest duplication is not in tooling: 8 identical `getConfig` wrappers, 4 hand-rolled TTL-claim "cooldowns" while `claimCooldown` already exists in `@lumi/module-kit`, 7 hand-rolled `createMockServices` and 3 role-grant reconcilers. One `@lumi/module-kit/addon` subpath removes ~600 LOC and needs no new package.
- Test count is inflated: `booster-roles/tests/roles.test.ts` contains tautologies (`Math.max` re-implemented) and one `expect(true).toBe(true) // placeholder` at line 421.

## Findings

### F1 — Replace `scripts/validate.ts` manifest checks with the core `ModuleManifestSchema`
- Severity: high
- Category: coherence
- Where: `scripts/validate.ts:29-37`, `scripts/validate.ts:49-125`; `lumi-v2/packages/module-runtime/src/manifest.ts:56-90`
- Problem: `validate` is the first CI gate but re-implements ~90 lines of manifest rules by hand and lags the real schema. Verified: `ModuleManifestSchema.safeParse` accepts all 11 manifests, while `validate.ts` omits checks for `configFields[].type` enum, `configFields[].key` regex, `displayName` ≤50, `configKey` regex, `entry` extension/`..` traversal, `dependencies`, `capabilities[]` shape. An addon with `type: "multi-rolex"` or `entry: "../../index.ts"` passes CI and then fails install.
- Fix: delete `validateManifest` and the `ManifestRequired` list; `import { ModuleManifestSchema } from "@lumi/module-runtime"` and map zod issues to `path: message` strings. Keep only the addon-specific checks that the core schema cannot know (dir-name equality, entry file exists, default export, README present, import allowlist). Add a `scripts/tsconfig.json` so this file is typechecked (see F6).
- Effort: S
- Confidence: high
- Dedupe-key: validate-duplicates-manifest-schema

### F2 — Scaffolder emits addons that break the Components V2 invariant
- Severity: high
- Category: bug
- Where: `scripts/create.ts:59`, `:60`, `:66-70`, `:92-102`
- Problem: generated `index.ts` replies with `interaction.reply({ content, ephemeral: true })` — raw content, no `@lumi/ui` card, deprecated `ephemeral` flag (still typed in `discord.js`, so it typechecks). Generated manifest uses `category: "Add-ons"` (not in the allowed set), `version: "1.0.0"` (every real addon is 2.x), `configFields: [{ key, name, defaultValue }]` (`name`/`defaultValue` are not the `label`/`default` keys the schema/UI use) and omits `configKey`, `requirements`, `conflicts`, `capabilities`, `endUserDataStatement` boilerplate. `bun run validate` passes this output.
- Fix: template from a known-good addon (`thread-cleaner` is the smallest compliant one, 30-line `index.ts`) — emit `makeInfoCard` + `ephemeralCard()`, `configKey`, full manifest field set, and category defaulted to `Utility`. Add a `validate` assertion that a scaffolded addon round-trips `ModuleManifestSchema` (F1 makes this free).
- Effort: S
- Confidence: high
- Dedupe-key: create-scaffolder-noncompliant

### F3 — Delete the banned-package path mappings so typecheck is a real gate
- Severity: high
- Category: security
- Where: `tsconfig.json:29-38`, `tsconfig.json:43`
- Problem: `tsconfig.json` resolves `@lumi/db`, `@lumi/redis`, `@lumi/cache`, `@lumi/module-runtime`, `@lumi/downloader`, `@lumi/scheduler`, `@lumi/permits`, `@lumi/observability` into `.lumi/packages/*`. Those are exactly the imports AGENTS.md §3 forbids, so the compiler gives an addon full type support for the forbidden surface; `tsc` cannot fail on them and only Biome stands in the way. This is an accidental affordance, not a convenience: nothing in the 111 addon files imports them.
- Fix: delete all 8 mappings (keep only `@lumi/module-kit`, `@lumi/module-kit/testing`, `@lumi/foundation`? — see F10, drop foundation too, and `@lumi/ui`). A banned import then fails both `tsc` (cannot resolve) and Biome, which is what "untrusted addon" means. Verify with `bunx tsc --noEmit` (currently exit 0, still 0 after removal).
- Effort: S
- Confidence: high
- Dedupe-key: tsconfig-maps-banned-packages

### F4 — One config wrapper instead of eight copies (with one divergent copy)
- Severity: medium
- Category: bloat
- Where: `booster-roles/config.ts:24-37`, `confessions/config.ts:20-26`, `dragme/config.ts:14-19`, `economy-games/data.ts:43-60`, `multi-lounge/data.ts:57`, `promoter/data.ts:48`, `rolementions/config.ts:55-63`, `thread-cleaner/config.ts:15-21`
- Problem: eight addons write the same `getConfig = readTypedConfig(services, ConfigSchema, ConfigKey, guildId, { fallback: ConfigSchema.parse({}) })` (~120 LOC of pure boilerplate), and `booster-roles` additionally wraps it in `try/catch` that logs and silently returns defaults — a fallback the other seven do not have and that AGENTS.md §9 ("zero silent fallbacks") forbids. Naming also forks: `getConfig` (7×) vs `readConfig` (1×).
- Fix: expose `defineConfig({ key, schema })` from `@lumi/module-kit` returning `{ schema, key, get(services, guildId), save(...), invalidate(...) }`; each addon declares one line. Delete the eight wrappers and the booster-roles try/catch (let `readTypedConfig`'s own error path handle it).
- Effort: M
- Confidence: high
- Dedupe-key: config-getter-duplication

### F5 — Four hand-rolled cooldowns while `claimCooldown` already exists
- Severity: medium
- Category: coherence
- Where: `confessions/data.ts:602-621` (own `claimCooldown` via `helpers.cache.setNx`), `confessions/listeners/handlers/confess.ts:13-14` (imports the *kit* `claimCooldown`/`clearCooldown` in the same addon), `multi-lounge/data.ts:202-221`, `promoter/engine.ts:317-318`, `thread-cleaner/listeners/message-create.ts:25-26`
- Problem: the same "atomically claim a key with TTL, release on failure" primitive is implemented four times on top of `services.helpers.cache.setNx`/`del`, and `confessions` does it twice in one addon (kit import in the handler, local copy in `data.ts`). `multi-lounge` and `confessions` also each re-derive `cooldownKey()` builders. Divergent semantics are already visible: `.catch(() => false)` in `confessions/data.ts:612` vs unhandled rejection in `multi-lounge`.
- Fix: use `claimCooldown`/`clearCooldown` from `@lumi/module-kit` everywhere; delete `confessions/data.ts:602-621` and `multi-lounge/data.ts:202-221`. Where a TTL claim is not user-facing cooldown (`promoter`, `thread-cleaner` dedupe markers), use `tryKeyLock(services, key, ttlMs)` so the lock namespace and release semantics are uniform.
- Effort: S
- Confidence: high
- Dedupe-key: cooldown-claim-duplication

### F6 — `scripts/` is linted but never typechecked, and holds the two riskiest files
- Severity: medium
- Category: tests
- Where: `tsconfig.json:43` (`"exclude": [..., "scripts", ...]`), `package.json:8-10`
- Problem: `typecheck` explicitly excludes `scripts`, so `create.ts` and `validate.ts` — generator and gate, the two files that can corrupt every addon — are the only TS in the repo with no type checking. `lint` covers them (`biome.json:9` `**/*.ts`), which is why they still look verified.
- Fix: drop `scripts` from `exclude` (the offending code is plain `node:fs`/`node:path`, it typechecks) or add `scripts/tsconfig.json` extended from the root and a `"typecheck:scripts"` script chained into `typecheck`.
- Effort: S
- Confidence: high
- Dedupe-key: scripts-excluded-from-typecheck

### F7 — Committed machine-specific path fallback in setup/link scripts
- Severity: medium
- Category: bug
- Where: `scripts/setup.sh:18-19`, `scripts/link.sh:14-15`
- Problem: both scripts silently fall back to `/home/rebiz/opt/workdir/lumi-v2` when `../lumi-v2` is absent — a path that exists only on the author's machine. On any other checkout the fallback is dead code; on this machine it masks a missing `LUMI_PATH` and can link against an unrelated tree. It is exactly the "silent fallback" pattern AGENTS.md §9 bans, and `setup.sh` will happily create `.lumi` + `node_modules` against the wrong core.
- Fix: delete both `-d "/home/rebiz/..."` blocks. Keep `LUMI_PATH` → `../lumi-v2` → `../Lumi` and fail loudly (the scripts already error out correctly afterwards).
- Effort: S
- Confidence: high
- Dedupe-key: hardcoded-abs-path-fallback

### F8 — Three addons implement the same "grant/revoke a role and self-heal" engine
- Severity: medium
- Category: coherence
- Where: `activity-roles/logic.ts:47-105`, `activity-roles/runtime.ts:71-145`, `activity-roles/tasks/sweep.ts:24-98`, `activity-roles/data.ts:9` · `promoter/engine.ts:46-53`, `:234-327` · `booster-roles/roles.ts:275-301`, `booster-roles/tasks/sweep.ts:26-122`
- Problem: 7,535 LOC across `activity-roles` (1,921), `promoter` (1,645) and `booster-roles` (3,969) each implement: parse `presence.activities` → match rules → claim a sweep lock → `mapWithConcurrency` over targeted members → add/remove role → persist a per-member grant record → revoke. `activitiesFromPresence` (`activity-roles/logic.ts:47`) and `customStatusText` (`promoter/engine.ts:46`) both walk `presence.activities` to extract the same custom-status `state`; both sweeps share the `SweepLockTtlMs = 9 * 60_000`/`mapWithConcurrency` skeleton. `booster-roles` is 2.4× `activity-roles` for what is the same reconciler plus a custom-role CRUD surface.
- Fix: add two primitives to `@lumi/module-kit` (`presenceText(presence)` returning normalized custom-status text; `reconcileRoleGrants({ services, guild, targets, desired, record })` wrapping lock+`mapWithConcurrency`+grant-record persistence). Then: `promoter` drops `customStatusText` and its sweep wrapper; `activity-roles` and `booster-roles` drop their sweep bodies. Do **not** merge the addons themselves — they are separately togglable, which is correct.
- Effort: L
- Confidence: medium
- Dedupe-key: role-grant-reconciler-triplication

### F9 — Seven hand-rolled `createMockServices`, six users of the shared harness
- Severity: medium
- Category: tests
- Where: `confessions/tests/cache.test.ts:15`, `economy-games/tests/services.test.ts:19`, `dragme/tests/dragme.test.ts:31`, `multi-lounge/tests/lounge.test.ts:69`, `promoter/tests/promoter.test.ts:106`, `rolementions/tests/rolementions.test.ts:19`, `activity-roles/tests/runtime.test.ts:56`
- Problem: `@lumi/module-kit/testing` ships `createMockModuleServices` and 6 test files use it, but 7 files build a second, incompatible mock: `confessions/tests/cache.test.ts:15-120` and `multi-lounge/tests/lounge.test.ts:69-160` re-implement `cache.get/getOrLoad/set/has/del`, `moduleData` key encoding and `moduleConfig` from scratch, while `economy-games`, `dragme`, `promoter` wrap the mock with ad-hoc override bags. Mocks mutate the mock object directly (`dragme/tests/dragme.test.ts:24` casts `helpers.cache as { distributed: boolean }`), so the harness contract is unknown to the type system.
- Fix: make `createMockModuleServices` cover the four things every addon needs — `{ configValue, data: entries[], cache: boolean, distributed: boolean, calls: recorder }` — and delete the 7 local builders. Where a test needs a `Role`/`Member`/`Channel`, add `createMockRole/createMockGuild/createMockChannel` to `@lumi/module-kit/testing` (`promoter/tests/promoter.test.ts:47-105` and `multi-lounge/tests/lounge.test.ts:17-68` are the two existent implementations to lift).
- Effort: M
- Confidence: high
- Dedupe-key: test-mock-duplication

### F10 — Normalize the manifest set and add the missing shared template
- Severity: low
- Category: docs
- Where: all 11 `*/manifest.json`; `AGENTS.md:41-67`
- Problem: all 11 manifests are structurally schema-valid (verified against `ModuleManifestSchema`) but inconsistent as a set: `requirements: []`/`conflicts: []`/`capabilities: []` appear 11× as pure noise; `configFields` shape forks — `confessions` channel fields carry `required` but no `default`, `multi-lounge.baseChannelIds` and `promoter.promoterRoleId`/`logChannelId` have no `default` while siblings do, `economy-games` omits `category` grouping that `promoter` uses, `channelTypes` appears as `[0]` in `confessions` but `[0, 5]` in `booster-roles` for the same "log channel" concept. No addon declares `minBotVersion` or `dependencies`, though the core schema supports them (`manifest.ts:70-75`) — so every addon claims compatibility with every bot version. `confessions` alone is `2.1.0`.
- Fix: publish one `manifest.template.json` in the repo root, derived from the core schema with all defaults explicit, and require every `configFields` entry to specify `type`, `label`, `default` (+ `channelTypes` for channel types, `min/max` for numbers). Delete the three empty arrays (core defaults them to `[]`). Add `minBotVersion` to all 11, set to the current core minor.
- Effort: S
- Confidence: high
- Dedupe-key: manifest-set-inconsistency

### F11 — The Components V2 / no-`embeds` rule is enforced by nothing
- Severity: medium
- Category: ui
- Where: `biome.json:38-58` (only `noRestrictedImports`), `scripts/validate.ts:150-182` (import allowlist only), `CONTRIBUTING.md:39`
- Problem: I proved the banned-import rule *does* fire on addon files (probe: `addon/probe.ts` → `lint/style/noRestrictedImports`, `@prisma/client` rejected), but that is the only semantics Biome enforces. `EmbedBuilder` is exported by the allowed `discord.js`, so `new EmbedBuilder()` lints clean; `validate.ts` only looks at import specifiers, and `content`+`ephemeral` replies typecheck (F2 exploits exactly this). Today there are 0 hits for `EmbedBuilder|embeds:` — compliance is by discipline, not by gate, and the scaffolder already points the wrong way.
- Fix: add a Biome `noRestrictedSyntax` (or GritQL) rule banning `EmbedBuilder` identifiers and `embeds:` properties under `**/*.ts`, and a `validate.ts` regex for `embeds:`/`new EmbedBuilder` as a second net. This is a gate, not a new tool.
- Effort: S
- Confidence: high
- Dedupe-key: components-v2-unenforced

### F12 — Placeholder and tautological tests inflate the green count
- Severity: low
- Category: tests
- Where: `booster-roles/tests/roles.test.ts:404-422`, `:395-401`
- Problem: 362/362 pass, but `roles.test.ts:421` is `expect(true).toBe(true); // placeholder for logic documentation` — it asserts nothing and documents `botRoleGuard`, which is real security-relevant role-hierarchy logic (matched to `booster-roles/roles.ts:344`). Lines 408-413 re-implement `Math.max(1, anchor.position)` and assert the re-implementation instead of calling `roles.ts`; `:395-401` does the same for a `Set` dedupe. All three pass if `roles.ts` is deleted.
- Fix: delete `:404-422` and `:395-401`, or convert them to call the exported functions with the already-present mock guild (`roles.test.ts` builds one). The behaviour they name (`botRoleGuard` rejecting `position >= botMember.roles.highest.position`) is worth a real test since it is a privilege-escalation guard.
- Effort: S
- Confidence: high
- Dedupe-key: placeholder-tests-booster-roles

## Duplication matrix (concern → 11 locations → what the shared layer should own)

| Concern | Implementations | Shared primitive to own it |
|---|---|---|
| Config read | `booster-roles/config.ts:24`, `confessions/config.ts:20`, `dragme/config.ts:14`, `economy-games/data.ts:43`, `multi-lounge/data.ts:57`, `promoter/data.ts:48`, `rolementions/config.ts:55`, `thread-cleaner/config.ts:15` (8 of 11) | `defineConfig({key,schema})` → `.get()/.save()/.invalidate()` |
| Module name constant | 10 literals (`data.ts` ×5, `config.ts` ×3, `constants.ts` ×1, + `booster-roles/config.ts:5`) + 10× `services.moduleName ?? ModuleName` | `defineModule` should inject `ctx.moduleName` so no addon hardcodes it |
| Cooldown / TTL claim | `confessions/data.ts:602`, `multi-lounge/data.ts:202`, `promoter/engine.ts:317`, `thread-cleaner/listeners/message-create.ts:25` | `claimCooldown` / `tryKeyLock` (already in `@lumi/module-kit`) |
| Card/UI helpers | `activity-roles/ui.ts:26`, `booster-roles/ui.ts:104`, `confessions/ui.ts:268`, `dragme/ui.ts:44`, `economy-games/ui.ts:165`, `promoter/ui.ts:80`, `rolementions/ui.ts`, `status/ui.ts`, `thread-cleaner`, `utility/ui.ts` — each re-derives relative-time strings via `formatTimestamp(...,"R")` and its own empty-state copy | `@lumi/ui`: `relativeTime(date)` and `emptyStateCard(title, hint)` |
| Role hierarchy check | `booster-roles/roles.ts:275/344/364/410`, `economy-games/data.ts:1021`, `promoter/engine.ts:59/:163/:203`, `promoter/index.ts:224` | already `canManageRole`/`canManageMember` — good; nothing to add, but F8's reconciler should wrap it once |
| Error handling / logging | 133 `catch(() => …)` sites; only `booster-roles` logs cache failures (`data.ts` warn×4), the rest swallow; `@lumi/ui` error cards rebuilt per addon | `safeDiscord(op, {onError})` in module-kit + one `showError(interaction, message)` card helper |
| Test harness | 7 local `createMockServices` + 6 uses of `createMockModuleServices`; `createMockRole/Member/Guild/Channel` exist only inside `promoter`/`activity-roles`/`multi-lounge` tests | `@lumi/module-kit/testing`: configurable mock services + Discord entity factories |
| Sweep loop | `activity-roles/tasks/sweep.ts:24`, `booster-roles/tasks/sweep.ts:97`, `promoter/engine.ts:234`, `multi-lounge/lounge.ts:480`, `rolementions/protection.ts:233` | `reconcileRoleGrants` / `guardedSweep({lockTtlMs, concurrency})` |
| Presence/status parsing | `activity-roles/logic.ts:47`, `promoter/engine.ts:46` | `presenceText(presence)` |
| Custom-id prefixes | `booster-roles/ids.ts:1-30` (centralised, good) vs inline `` `${ModuleName}:…` `` in `activity-roles/ui.ts:12`, `dragme/ui.ts:15`, others | keep `ids.ts` pattern; make it the documented default |

## Deletion candidates (table)
| path | reason | risk |
|---|---|---|
| `scripts/validate.ts:29-37,49-125` | hand-rolled manifest schema, superseded by `ModuleManifestSchema` (F1) | low — all 11 manifests already parse against the core schema |
| `tsconfig.json:29-38` | 8 path mappings that make banned imports typecheck (F3) | low — no addon imports them |
| `tsconfig.json` `@lumi/foundation` mapping + `AGENTS.md:36` + `validate.ts` allowlist entry | `@lumi/foundation` is imported 0 times across 111 files | none |
| `scripts/setup.sh:18-19`, `scripts/link.sh:14-15` | hardcoded `/home/rebiz/...` fallback (F7) | none |
| `confessions/data.ts:602-621`, `multi-lounge/data.ts:202-221` | duplicate `claimCooldown`/`release` (F5) | low — kit versions already imported in `confess.ts` |
| `booster-roles/config.ts:30-36` | try/catch returning defaults, unique to this addon (F4) | low |
| `booster-roles/tests/roles.test.ts:395-401,404-422` | tautologies + `expect(true)` placeholder (F12) | none |
| the 10× `services.moduleName ?? ModuleName` fallbacks (`rolementions/config.ts:75`, `booster-roles/config.ts:21`, +8 siblings) | same shim re-declared per addon; `moduleNameOf()` in `booster-roles` is the one good version, and it too only exists because `defineModule` doesn't hand the name back | low — fold into F4/F10 template once `ctx.moduleName` exists |
| empty `requirements/conflicts/capabilities` in 11 manifests | core schema defaults them to `[]` (F10) | none |
| `.github/dependabot.yml` npm entry | `package.json` has zero dependencies; the npm ecosystem update can only ever produce empty PRs | none |

## Do-not-touch
- `.lumi` → core and `node_modules` → `.lumi/node_modules` symlinks: both are gitignored (`.gitignore:2-3`) and CI recreates them (`ci.yml:27`); this is the intended resolution mechanism, not a hack.
- `tsconfig.json` `"strict": true` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`: stricter than core in places and worth keeping; don't "align" it downward.
- The five addons with **no** `dataLifecycle` (`multi-lounge`, `rolementions`, `status`, `thread-cleaner`, `utility`): each genuinely stores no per-user data, and their `endUserDataStatement` matches. Do not add empty GDPR hooks for symmetry.
- `booster-roles` and `activity-roles` staying separate addons (despite ~5,900 shared-LOC worth of duplication): togglability is a hard invariant; share primitives, not the module.
- `@lumi/foundation` remaining in the *root* allowlist is not what F3 argues against — only its dead tsconfig mapping/allowlist entry in the addons repo is.
