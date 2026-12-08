# mod-roles — Autorole, Bulkrole, Voiceroles + shared role helpers

Scope: `modules/roles/{autorole,bulkrole,voiceroles}/**`, `modules/shared/roles.ts`, `packages/db/src/helpers/roles.ts`, `packages/module-kit/src/helpers.ts`, `src/admin/panel/roles/*`, `lumi-addons/{activity-roles,booster-roles}` (manifest/README/runtime/roles) | Files: 26 | LOC: 4,702 slice + ~1,200 supporting

## Summary (max 6 bullets)

- 1,174 LOC of admin panel code (`autorole/admin.ts` 538, `voiceroles/admin.ts` 636) is **dead**: nothing imports it and neither module declares `admin:` in `defineModule`, which is the only wiring the panel registry understands.
- All three modules do role hierarchy state via `modules/shared/roles.ts`, which duplicates `@lumi/module-kit` (`canManageRole` name collides with a different signature) — and addons cannot import it, so it is the wrong home by construction.
- Autorole and Voiceroles have **no failure model**: autorole retries permanently-failing roles forever with no attempt counter, voiceroles has no reconciliation sweep at all, so a role survives bot downtime indefinitely.
- Bulkrole is the only one with a real lease/claim design (good), but it re-fetches the full member list per job per minute and its completion condition (`failed >= total`) misclassifies mostly-successful jobs.
- Feature overlap with `lumi-addons/activity-roles` and `lumi-addons/booster-roles` is **zero**; the overlap is helper-level (role availability, hierarchy, add/remove) and should be resolved in `@lumi/module-kit`, not by deleting modules.
- Tests cover only pure functions; several of the tested functions (`isPendingDue`, `selectDuePending`, `applyProgress`, `isGraceExpired`, `selectExpiredSessions`, `shouldRemoveOnLeave`) are unreachable production dead code.

## Findings

### F1 — Delete the dead admin panel implementations in autorole and voiceroles
- Severity: high
- Category: bloat
- Where: `modules/roles/autorole/admin.ts:1-538`, `modules/roles/voiceroles/admin.ts:1-636`, `src/admin/panel/registry.ts:47-72`, `packages/module-kit/src/index.ts:54-67`
- Problem: These two files export `render*`/`handle*Action`/`handle*Modal` but are imported by nothing (`grep handleAutoroleAction|handleVoiceRolesAction` → only self-references). The panel only dispatches to `ModuleDefinition.admin` (`src/core/modules.ts:692-695`) and neither `autorole/index.ts:476` nor `voiceroles/index.ts:321` declares `admin`, so this is 1,174 LOC of unreachable code. It also could not be wired as-is: their signatures take `BotServices` while `ModuleAdminDefinition.handleAction` passes `ModuleServices`, and they import upward into `src/admin/panel/common.js`, inverting the "panel is a delegating router" boundary.
- Fix: Delete both files outright (and drop the now-unused `AutoroleModuleName`/`VoiceRolesModuleName` re-exports). Then add a real 40-line `admin` block to each `defineModule` that delegates to the existing `/autorole` and `/voice-roles` command handlers, or — better — accept that `manifest.json configFields` already renders these settings in the generic module-settings panel (`src/admin/panel/moduleSettings.ts:188`) and ship no bespoke panel at all.
- Effort: S
- Confidence: high
- Dedupe-key: dead-module-admin-panels

### F2 — Make `@lumi/module-kit` the single home for role helpers and delete the duplicated copies
- Severity: high
- Category: coherence
- Where: `modules/shared/roles.ts:169` (`canManageRole`) vs `packages/module-kit/src/helpers.ts:258`; `modules/shared/roles.ts:258` (`fetchMember`) vs `helpers.ts:202` (`resolveMember`); `modules/shared/roles.ts:252` (`botMember`) vs `helpers.ts:214` (`resolveBotMember`); `modules/shared/roles.ts:38` (`readConfig`) vs `helpers.ts:74` (`readTypedConfig`) vs `modules/shared/security.ts:25` (`readModuleConfig`); `modules/shared/roles.ts:33` vs `src/admin/panel/roles/shared.ts:35` (`roleMentions`); `roleIdsOf` also at `modules/community/tickets/access.ts:26`, `modules/moderation/mod/helpers.ts:158`, `modules/role-menus/menu/commands/shared.ts:18`.
- Problem: `modules/shared/roles.ts` is a parallel implementation of helpers that already exist in `@lumi/module-kit`, including a same-name-but-different-semantics `canManageRole(guild, role)` vs module-kit's `canManageRole(bot, role)` — easy to import the wrong one. It is also structurally unsharable: `lumi-addons/*` can only import `@lumi/module-kit`, `@lumi/module-kit/testing`, `@lumi/ui`, so `activity-roles/runtime.ts:1-40` and `booster-roles/roles.ts:344` re-implement the same hierarchy checks a third and fourth time. `readTypedConfig` exists, is namespaced-cached and invalidating, and has **zero callers** in `modules/`.
- Fix: Canonical set = `@lumi/module-kit`: `canManageRole`, `canManageMember`, `resolveManageableRole`, `resolveMember`, `resolveBotMember`, `resolveGuild`, `readTypedConfig`/`invalidateTypedConfig`. Add one new exported `applyMemberRoles(services, guild, member, roleIds, { mode, reason, retries }) → { changed, failed }` to module-kit (today's `addMemberRoles`/`removeMemberRoles` at `modules/shared/roles.ts:270-327` with the hierarchy pre-check folded in and a bounded retry per role). Delete `shared/roles.ts`; keep only `parseRoleIds` (move to module-kit too) and `roleMentions` (move to `@lumi/ui` as a formatter). Migrate the 21 files importing `shared/roles.js`, plus `readModuleConfig` in `shared/security.ts` and `fetchMember` in `role-menus/menu/service.ts:166` / `shared/security.ts:185`.
- Effort: L
- Confidence: high
- Dedupe-key: role-helper-fragmentation

### F3 — Autorole's pending queue never terminates a permanently failing row, and grows without bound
- Severity: high
- Category: bug
- Where: `modules/roles/autorole/store.ts:83-147` (`listDue(..., 200)`, `:109-114`, `:138-143`), `packages/db/src/helpers/roles.ts:106-119`
- Problem: A row whose roles can never be applied (role above the bot, role deleted, member has a role the bot can't touch) is never deleted — `result.failed.length > 0` just increments `failed` — so it is retried every minute forever. Because `listDue` orders by `assignAt asc` with `take: 200`, those permanently-failing rows are always at the head of the queue and starve new joins in a busy guild (head-of-line blocking). The same loop leaks rows when `config.enabled === false` (`:110`) or paused (`:113`): it `continue`s without deleting or counting.
- Fix: Add `attempts Int @default(0)` and `nextAttemptAt DateTime` to `AutorolePending`; on failure `attempts++`, back off exponentially (1m→5m→1h, cap 24h) and hard-delete at `attempts >= 5` with a warn log. Order `listDue` by `nextAttemptAt asc` and add `@@index([nextAttemptAt])`. When the module/guild config is disabled, delete or park the rows instead of skipping them. Also add a retention sweep (`assignAt < now - 30d`).
- Effort: M
- Confidence: high
- Dedupe-key: autorole-queue-unbounded-retry

### F4 — Autorole silently discards failures on the immediate (delay = 0) path
- Severity: high
- Category: bug
- Where: `modules/roles/autorole/index.ts:462-465`
- Problem: `delaySeconds` defaults to `0` (`autorole/config.ts:10`), so the default path is `await addMemberRoles(...)` whose `{ changed, failed }` result is thrown away — a hierarchy/permission failure on join is completely invisible (no log beyond the per-role warn, no retry, no modlog). Only the delayed path gets the durable retry treatment, which means the *default* configuration is the least reliable one.
- Fix: Always enqueue and let the worker assign, even when the delay is 0 (`enqueueAutorole` with `delaySeconds: 0` and have the tick pick it up, or call `processPendingAutoroles({ guildId, userId })` right after enqueue). If the immediate path is kept, inspect `result.failed` and enqueue exactly the failed role IDs for retry.
- Effort: S
- Confidence: high
- Dedupe-key: autorole-immediate-failure-swallowed

### F5 — Voiceroles has no reconciliation sweep, so roles survive bot downtime permanently
- Severity: high
- Category: bug
- Where: `modules/roles/voiceroles/voice.ts:192-209`, `packages/db/src/helpers/roles.ts:367-372`, `modules/roles/voiceroles/index.ts:347-355`
- Problem: The only removal paths are a live `voiceStateUpdate` and the grace cron, which queries `graceUntil != null`. A session created for a member who was in VC when the bot restarted, or who left while the bot was offline, has `graceUntil = null` and is never inspected again — the member keeps the role forever and `VoiceRoleSession` grows. `activity-roles` already solves this with a 10-minute reconciliation sweep (`activity-roles/index.ts` task) that compares stored grants to live state; voiceroles has no equivalent.
- Fix: Add a `reconcile` task per guild on a 10-minute cron: page `voiceRoleSession` for members who are not in any voice channel (`member.voice.channelId == null`) and remove the role + delete the session. Also make `listExpiredSessions` cover `graceUntil: null AND joinedAt < now - 6h` so orphaned rows surface without a full guild scan.
- Effort: M
- Confidence: high
- Dedupe-key: voiceroles-no-reconcile-sweep

### F6 — Deleting a voice role mapping strands the role on every connected member
- Severity: medium
- Category: bug
- Where: `packages/db/src/helpers/roles.ts:284-299`, `modules/roles/voiceroles/index.ts:298-318`
- Problem: `deleteMapping` deletes every `voiceRoleSession` row for that channel and the mapping, but never removes the role from members currently connected — with the session gone there is now no record that the bot granted it, and `voice.ts:163-167` deliberately refuses to track a role the member already holds. Result: a permanent stray role for everyone in the channel at delete time. Same bug on `channelDelete`.
- Fix: In `deleteVoiceRoleMapping`, first resolve the session rows and call `removeMemberRoles` for each session holder before deleting the rows; if the guild/member is unavailable, keep the session row (so the reconciler from F5 can finish) rather than deleting it.
- Effort: S
- Confidence: high
- Dedupe-key: voiceroles-delete-mapping-strands-role

### F7 — Replace voiceroles' bespoke config cache with `readTypedConfig`
- Severity: medium
- Category: coherence
- Where: `modules/roles/voiceroles/config.ts:13-65`
- Problem: A local `Map` + hand-rolled LRU eviction + 15s TTL, the 4th copy of this pattern (`community/leveling/config.ts:148`, `logging/logs/config.ts:26`, `utility/tempvc/config.ts:33`). It is per-process, so a config change saved on replica A is unseen on replica B until TTL expiry, and `clearConfigCache` is only called on module unload (`voiceroles/index.ts:361`) — never on save, so the dashboard shows 15s of contradictory state. `@lumi/module-kit`'s `readTypedConfig(services, schema, key, guildId, { ttlMs })` already does namespaced L1+L2 `getOrLoad` plus `invalidateTypedConfig` on the shared Redis cache.
- Fix: Delete `setCachedConfig`/`configCache` and implement `getVoiceRolesConfig` as `readTypedConfig(services, VoiceRolesConfigSchema, VoiceRolesConfigKey, guildId, { ttlMs: 15_000, fallback: VoiceRolesConfigSchema.parse({}) })`; call `invalidateTypedConfig` after any config write. Same substitution applies to the other three modules (CROSS: `zz-orchestrator-cross-cutting`).
- Effort: S
- Confidence: high
- Dedupe-key: config-cache-duplication

### F8 — Bulkrole re-fetches the entire member list for every job on every tick
- Severity: medium
- Category: perf
- Where: `modules/roles/bulkrole/runner.ts:98-125`, `modules/roles/bulkrole/index.ts:73-87`
- Problem: `processBulkRoleJobs` runs `listRunnable(10)` and then, per job, `guild.members.fetch()` (a full member-list fetch when the cache is cold) plus a re-evaluation of the filter over every member — up to 10 full guild fetches per minute on a busy instance. `/bulkrole start` also does a full `guild.members.fetch()` for the dry-run count (`index.ts:73-87`), i.e. the command blocks on a complete member scan before replying.
- Fix: Persist the resolved target member IDs (or cursor `after` snowflake) on the job at creation and have the worker page through them with `guild.members.list({ limit: 100, after })`, storing the cursor on the job row. Then each tick is one paginated request, not a full scan. Do the same for the dry run, or cap the preview at the first 1,000 members and say so in the card.
- Effort: M
- Confidence: high
- Dedupe-key: bulkrole-full-member-refetch

### F9 — Bulkrole's completion rule misclassifies mostly-successful jobs and can loop forever
- Severity: high
- Category: bug
- Where: `modules/roles/bulkrole/worker-logic.ts:36-41`, `modules/roles/bulkrole/runner.ts:124-160`
- Problem: `total` is a snapshot taken at creation while `changes` is recomputed from live member state every tick, so (a) a job with 190 successes and 10 permanently failing members flips to `failed` once cumulative `failed` reaches `total` — the "failed" counter counts the same 10 members again on every tick — and (b) members who join after the job starts are included in `changes`, so `remaining` may never reach 0 and the job runs indefinitely. Neither counter is capped, so `processed + failed` can exceed `total` (`progressPercent` clamps to 100 and hides it).
- Fix: Make the target a frozen member-ID set (see F8) so `total` and the work list agree; count each target at most once (`attempted`/`failed` as subsets of `total`); advance `processed` by `succeeded + failed` and complete when `processed >= total`; add `attempts` with a cap so a permanently failing member is recorded as failed and skipped rather than re-attempted every minute.
- Effort: M
- Confidence: high
- Dedupe-key: bulkrole-progress-accounting

### F10 — Bulkrole has no job retention and its index does not serve its query
- Severity: medium
- Category: perf
- Where: `packages/db/prisma/schema.prisma:639-656`, `packages/db/src/helpers/roles.ts:144-149`
- Problem: `bulk_role_jobs` grows forever — nothing prunes completed/cancelled/failed rows, and `/bulkrole status` only ever shows 5. `listRunnable` queries `status IN (...) ORDER BY createdAt` with **no** `guildId` filter, so `@@index([guildId, status])` is useless for it and every tick does a cross-guild scan + sort.
- Fix: Add `@@index([status, createdAt])` and a nightly retention task deleting terminal rows older than 30 days. Keep `@@index([guildId, status])` for the per-guild listing.
- Effort: S
- Confidence: high
- Dedupe-key: bulkrole-job-retention

### F11 — `/autorole run user:@x` is a guaranteed no-op under the default configuration
- Severity: medium
- Category: bug
- Where: `modules/roles/autorole/index.ts:322-361` (`isJoin: false` at `:342`), `modules/roles/autorole/config.ts:15`
- Problem: `onlyOnJoin` defaults to `true` and `evaluateAutoroleCandidate` rejects `isJoin === false` with "only applies on join", so the documented "queue this member" path always replies "Not Eligible" on a fresh configuration — then returns before processing the queue. The same dead path is duplicated in the (dead) admin panel at `admin.ts:420-436`.
- Fix: Manual runs should be exempt from the `onlyOnJoin` filter — evaluate with `isJoin: true` for an explicit user invocation (the filter exists to stop backfill, not to block an admin's deliberate one-member run), and don't gate the `return` on eligibility when a `user` was supplied.
- Effort: S
- Confidence: high
- Dedupe-key: autorole-run-user-noop

### F12 — Add tests for the three stateful paths that actually break
- Severity: medium
- Category: test
- Where: `modules/roles/autorole/tests/logic.test.ts`, `modules/roles/voiceroles/tests/logic.test.ts`, `modules/roles/bulkrole/tests/{filter,worker-logic}.test.ts`
- Problem: All 4 test files exercise pure functions only; zero coverage of `processPendingAutoroles`, `handleVoiceStateUpdate`, `expireVoiceGraceSessions`, `runBulkRoleJob`, `claimBulkRoleJob`. Worse, a third of the tested exports have no production caller (`isPendingDue`, `selectDuePending`, `applyProgress`, `graceUntilMs`, `isGraceExpired`, `selectExpiredSessions`, `shouldRemoveOnLeave`), so the suite's perceived coverage is inflated.
- Fix: Delete the dead exports and their tests, then add service-level tests with `createMockModuleServices` for: (1) autorole row with a permanently-failing role is eventually dropped and does not block a later due row; (2) autorole `enabled: false` does not leave rows due; (3) voicerole session with `graceUntil: null` and the member out of VC is cleaned by the reconciler; (4) `deleteMapping` removes the role from session holders; (5) bulkrole job with partial permanent failures reaches a terminal state with `processed <= total`; (6) two concurrent `runBulkRoleJob` calls for one job only process one batch (lease).
- Effort: M
- Confidence: high
- Dedupe-key: roles-stateful-tests

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `modules/roles/autorole/admin.ts` (538) | never imported; panel only dispatches via `ModuleDefinition.admin`, which the module does not declare | none — grep shows zero importers |
| `modules/roles/voiceroles/admin.ts` (636) | same | none |
| `modules/shared/roles.ts` (327) | duplicates `@lumi/module-kit` `canManageRole`/`resolveMember`/`resolveBotMember`/`readTypedConfig`; unsharable with addons | low — 21 importers, all migrated by F2 |
| `modules/shared/roles.ts:88-157` (`hasManageServer`, `hasManageRoles`, `hasRolePermit`, `canManageRolesCommand`) | duplicates `hasPermitAccess`/command-guard pipeline in module-kit + `src/core/commandGuards.ts` | low |
| `modules/roles/autorole/logic.ts:78-95` (`isPendingDue`, `selectDuePending`) | no production caller; DB does the filtering | none |
| `modules/roles/voiceroles/logic.ts:30-55` (`graceUntilMs`, `isGraceExpired`, `selectExpiredSessions`, `shouldRemoveOnLeave`) | no production caller | none |
| `modules/roles/bulkrole/worker-logic.ts:43-55` (`applyProgress`) | no production caller; DB increments instead | none |
| `modules/roles/bulkrole/index.ts:181-188` (`progress` subcommand) | byte-for-byte same branch as `status` (`:356`) | none |
| `modules/roles/autorole/manifest.json` / voiceroles / bulkrole `capabilities` blocks | manifest `capabilities` is validated and never consumed (`module-runtime/src/manifest.ts:77`); nothing calls `capabilities.get("roles.*")` | low |
| `modules/roles/autorole/store.ts:55-68` (`countPendingAutoroles`, `cancelPendingAutoroles`) | 1-line pass-throughs over `services.helpers.roles.autorole`; inline them | none |
| `modules/roles/voiceroles/store.ts` (115) | every function is a 1-line pass-through to `services.helpers.roles.voiceRole`; collapse into `voice.ts` | none |

## Do-not-touch

- `modules/roles/bulkrole/runner.ts:48` lease-claim + `store.ts:59-66` — the only correct multi-replica job claim in this slice; keep it and reuse the pattern for autorole.
- `bulkrole/filter.ts` (pure, well-tested) and `bulkrole/worker-logic.ts` status transitions — the logic is sound; only the accounting inputs (F9) are wrong.
- `modules/shared/roles.ts:270-307` `changeMemberRoles` sequential per-role `member.roles[mode]` + `canBotManageGuildRole` pre-check: sequential (not `Promise.all`) is intentional — Discord's member-roles endpoint races and the per-role result is needed for the failure list.
- `voiceroles/voice.ts:163-167` (`tracked` / `!hasRole` guard): deliberately refuses to own roles it did not grant, so manually assigned roles are never stripped. Do not "simplify" it to `if (hasRole) return` — that would strip manual roles on leave.
- `autorole/index.ts:162` / `voiceroles/index.ts:122` `prefixOnly: true`: intentional, since the panels/commands carry 7 subcommands and the slash surface is mirrored by the dashboard.
- No feature duplication between `activity-roles` (presence-driven) and `booster-roles` (booster-owned custom roles) and this slice: none of the three core modules should be merged into or replaced by an addon, and no addon should be deleted for overlap. Only their helper code converges (F2).

## Long tail

- `modules/roles/bulkrole/index.ts:253` — `dry_run` defaults to `true`, so `/bulkrole start` never starts unless the admin passes `dry_run:false`; the subcommand name lies (high-severity UI trap, one-line fix: `?? false`).
- `modules/roles/autorole/store.ts:34-52` — `findByUser` then `createPending` is a check-then-act race against `@@unique([guildId, userId])`; a duplicated `guildMemberAdd` throws an unhandled rejection out of the listener. Use an upsert.
- `modules/roles/voiceroles/index.ts:262` — tells the user to run `/voiceroles add` but the slash command is registered as `voice-roles` (`:50`); `voiceroles` only exists as a prefix alias (`:121`).
- `modules/roles/voiceroles/voice.ts:146-147` — relies on `newState.member` being cached and silently skips the role when it is `null`; use `fetchMember(guild, newState.id)` like the rest of the module.
- `modules/roles/voiceroles/voice.ts:66-69` — guild missing is deleted and counted as `"failed"` while member missing is counted as `"skipped"`; both are "session dropped", so the metric is noise.
- `modules/roles/voiceroles/manifest.json:16` declares `provides: ["roles.voice"]` while the permit node everywhere is `roles.voiceroles`; bulkrole says `roles.bulk` vs `roles.bulkrole`. Pick one convention per module or drop the capability blocks.
- `modules/roles/autorole/index.ts:41-46` `knownRoles` + `parseOptionalRoleIds` — two local helpers for a 2-line filter; fold into `parseRoleIds`.
- `modules/roles/bulkrole/index.ts:397` — `getString("job", true)` is evaluated for `pause`/`resume`/`cancel` after the `status`/`progress` branches; a future subcommand added below will panic on a missing required option.
