# addon-activity-roles — Activity Roles (presence → role reconcile)

Scope: `lumi-addons/activity-roles/**` (read in full), cross-read `lumi-addons/{promoter,booster-roles}`, `lumi-v2/modules/roles/{autorole,voiceroles}`, `modules/shared/roles.ts`, `src/core/{dataLifecycle,modules,dispatch}.ts`, `packages/module-kit/src/{lock,data,helpers}.ts`, `packages/db/src/helpers/moduleData.ts` | Files: 16 | LOC: 1975

## Summary (max 6 bullets)

- **The brief's premise does not match this addon.** There is no message/voice counting, no per-window counters, no thresholds, no in-memory activity state. It is a live *presence matcher*: current activities → rule set → desired role set, reconciled against a durable `granted` ledger. Message-path cost is zero; there is nothing to make multi-replica unsafe in the measurement sense (state is `moduleData` + Redis cache + distributed `withKeyLock`).
- Real high-value issues: **missing actor-hierarchy check on rule creation (privilege escalation)**, and a **full `members.fetch({withPresences:true})` sweep per guild every 10 min** although presences are already in `guild.members.cache`.
- `runtime.ts` + `data.ts` + `tasks/sweep.ts` + 4 listeners (~460 LOC) are a near-clone of `promoter`'s `engine.ts` + `data.ts` (~570 LOC): same granted ledger, same coalesced reconcile, same sweep, same listener set. This is the engine to extract into `@lumi/module-kit`.
- Overlap with core `modules/roles/voiceroles` / `autorole` is conceptual only (grant a role while a condition holds; hierarchy checks). The *actionable* duplication is addon↔addon, plus three hand-rolled "can the bot manage this role" wrappers (`runtime.roleAvailability`, `promoter.manageableRole`, core `canManageGuildRole`).
- Revocation is flap-prone (no grace/debounce, unlike voiceroles' `graceSeconds`) and fails silently on hierarchy errors.
- Gates pass clean: `validate` 11/11, `typecheck` ok, `biome lint` clean, 21/21 tests. No `EmbedBuilder`/`embeds:` anywhere; all replies are `@lumi/ui` cards; banned imports absent.

## Findings

### F1 — Check the actor's role hierarchy, not just the bot's, before saving a rule
- Severity: high
- Category: security
- Where: `lumi-addons/activity-roles/commands/activityroles.ts:95-107`, `lumi-addons/activity-roles/runtime.ts:19-40` (`canManageRole` is bot-only, `packages/module-kit/src/helpers.ts:258-285`), canonical core behaviour `lumi-v2/modules/roles/voiceroles/index.ts:163-175`
- Problem: `addRule` only asks "can the **bot** manage this role". Any user with the `mod.*` permit can therefore register a rule that makes the bot hand out a role positioned **above the moderator's own highest role** (e.g. a near-top staff/Administrator role that still sits below the bot). Voiceroles/core refuses this by checking bot *and* actor, so the two role-granting surfaces enforce different policies.
- Fix: before `upsertRule`, resolve the actor member and reject when `actor.id !== guild.ownerId && actor.roles.highest.comparePositionTo(role) <= 0` (same rule as `canActorManageGuildRole`). Better: add `canManageRoleAs(guild, actor, role, me)` to `@lumi/module-kit` and use it from activity-roles, promoter and voiceroles so there is one helper.
- Effort: S
- Confidence: high
- Dedupe-key: actor-hierarchy-check-missing

### F2 — Stop fetching every member of every guild on a 10-minute timer
- Severity: high
- Category: perf
- Where: `lumi-addons/activity-roles/tasks/sweep.ts:45-56`, `:92-106`; same pattern `lumi-addons/promoter/engine.ts:245-250`
- Problem: `guild.members.fetch({ withPresences: true })` forces a full member+presence request per guild, per 10 minutes, forever, even when nothing changed. The addon's own README requires the Presence Intent, so presences are already streamed into `guild.members.cache`; the sweep is re-downloading state the gateway maintains. On a 20k-member guild this is a chunked rate-limited request every run, and the task loops guilds **sequentially** (`sweep.ts:96-105`), so a few large guilds can make one run exceed the 10-minute cron, overlapping with the next, while `SweepLockTtlMs = 9 * 60_000` (`sweep.ts:17`) expires mid-run and allows two replicas into the same guild.
- Fix: build candidates from `guild.members.cache` (presence + `listGrantedTargets`), and individually `members.fetch(id)` only for granted ids missing from the cache, via `mapWithConcurrency(..., 5, ...)`. Run guilds with `mapWithConcurrency(guilds, 3, ...)`. Same change in promoter; both disappear when F4 lands.
- Effort: M
- Confidence: high
- Dedupe-key: sweep-full-member-fetch

### F3 — Delete the `guildMemberUpdate` reconcile (it retriggers itself)
- Severity: medium
- Category: bloat
- Where: `lumi-addons/activity-roles/listeners/member-update.ts:14-40`, registered at `index.ts:48`
- Problem: every member update — including each role add/remove this module just performed — runs a full reconcile (rules cache read + `granted` read + possible writes). One presence-driven reconcile that adds 3 roles therefore produces 3 extra reconciles, each hitting `listRules`/`getGranted`; on role-heavy members this is a small event storm. The listener adds no signal that `presenceUpdate` (`listeners/presence-update.ts`) and `guildMemberAdd` do not already cover.
- Fix: **delete `listeners/member-update.ts` and its registration.** If a delta check is wanted instead, copy promoter's guard (`lumi-addons/promoter/index.ts:59-75`), which returns unless the tracked field actually changed. Low risk: the sweep is the documented repair path for anything missed.
- Effort: S
- Confidence: high
- Dedupe-key: member-update-listener-recursion

### F4 — Extract the presence→role engine shared with `promoter` into module-kit
- Severity: medium
- Category: coherence
- Where: `lumi-addons/activity-roles/data.ts:134-243` vs `lumi-addons/promoter/data.ts:106-188`; `runtime.ts:71-159` vs `promoter/engine.ts:103-232`; `tasks/sweep.ts:24-90` vs `promoter/engine.ts:234-306`; listener sets `activity-roles/index.ts:46-52` vs `promoter/index.ts:245`
- Problem: two addons independently implement the same engine — durable "roles I granted" ledger (`granted` key, 30 s cache + negative cache, `after`-cursor pagination), per-member coalesced reconcile lock (`activity-roles:…:${guild}:${user}`), `canManageMember`+`canManageRole` gate, add/remove with per-role error log, and a `mapWithConcurrency(...,5)` sweep over `members.fetch({withPresences:true})` filtered by `granted ∪ signal`. ~460 vs ~570 LOC with the same shape and the same bugs (F1/F2/F3/F8 exist in both).
- Fix: add `@lumi/module-kit` piece `presenceRoleEngine` (or a small `@lumi/presence-roles` package): `createGrantedLedger(services, moduleName)`, `reconcilePresenceRoles({ signal(member): string[] , onGranted?, onRevoked? })`, `sweepPresenceRoleGuilds(services, { signal })`, and `presenceRoleListeners({ signal })` returning the presence/add/remove listeners. `activity-roles` then keeps only `logic.ts` (activity matching) + commands; `promoter` keeps only status/tag matching + stats/logging. Do **not** merge the two addons — they are distinct user-facing features with different manifests.
- Effort: L
- Confidence: high
- Dedupe-key: presence-role-engine-dup

### F5 — Use `deleteForGuildUser`, not global `deleteForUser`, in the per-guild GDPR hook
- Severity: medium
- Category: bug
- Where: `lumi-addons/activity-roles/index.ts:36-43`; hook contract `lumi-v2/src/core/dataLifecycle.ts:131-160`
- Problem: `deleteUserData` is invoked **per guild** (`guildId, userId`), but the implementation calls `moduleData.deleteForUser(ModuleName, userId)`, which deletes the member's `granted` rows in *every* guild. The ledger is the only reason a granted role can ever be revoked; wiping it in guild B while the member still holds guild B's auto-role makes that role permanently unrevokable (it is now indistinguishable from a manual role). The same global delete is used by `booster-roles/index.ts:86` and `dragme/index.ts:52` — `economy-games/index.ts:89` is the correct per-guild pattern.
- Fix: `services.helpers.moduleData.deleteForGuildUser(guildId, ModuleName, userId)`, then invalidate that one cache key. If a truly global purge is wanted, it belongs in a separate owner-level command, not this hook.
- Effort: S
- Confidence: high
- Dedupe-key: gdpr-global-delete-in-guild-hook

### F6 — Say something when a matched role cannot be managed
- Severity: medium
- Category: bug
- Where: `lumi-addons/activity-roles/runtime.ts:120-135` (add path silently `skipped`), `:92-106` (remove path keeps the entry in `granted` forever), `commands/activityroles.ts:248-257` (check card)
- Problem: when a rule's role is above the bot, `@everyone`, or integration-managed, the add path adds the role id to `skipped` and logs **nothing**; the operator sees no error anywhere. `/activityroles check` then prints the role under "Roles matching now", which actively asserts the automation works. On the remove path a hierarchy failure leaves the id in the ledger, so every subsequent sweep re-attempts the same member indefinitely with no signal.
- Fix: log once per `(guildId, roleId)` at `warn` (dedupe with `claimCooldown` on `${ModuleName}:hierarchy:${guildId}:${roleId}`, 1 h) with the `canManageRole` reason; in `checkMember`, render skipped matches under a separate "Not manageable" section instead of "Roles matching now".
- Effort: S
- Confidence: high
- Dedupe-key: hierarchy-failure-silent

### F7 — Add a revocation grace period so a flickering presence stops role churn
- Severity: medium
- Category: bug
- Where: `lumi-addons/activity-roles/runtime.ts:107-118` (immediate `roles.remove`), `logic.ts:56-94` (substring match on live presence); canonical pattern `lumi-v2/modules/roles/voiceroles/logic.ts:22-43`
- Problem: matching is a substring test over the *current* activity list, which changes constantly (Spotify pausing, game switching, custom status edits). Every flip is an immediate add or remove: 2 Discord calls + a `granted` write per flip, and repeated member-update/reconcile events (F3). Audio-only "Listening" flap is the common case. Voiceroles already solved this with `graceSeconds`; activity-roles has no equivalent.
- Fix: don't remove inline. On "no longer desired", write `revokeAt = now + graceMs` into the granted record (a new `graceSeconds` config field, default ~300 s) and let the sweep (or a 1-min task) perform the removal when `revokeAt` has passed and the signal is still absent. Adds are still immediate.
- Effort: M
- Confidence: high
- Dedupe-key: revoke-grace-window

### F8 — Disabling the addon orphans every role it granted
- Severity: medium
- Category: bug
- Where: `lumi-addons/activity-roles/tasks/sweep.ts:28-30`, `index.ts:54-57` (`onUnload` is empty), core gates: `lumi-v2/src/core/modules.ts:888-894` (listeners gated by `isActive`) but `:909-917` (tasks registered unconditionally)
- Problem: listeners stop running the moment a guild disables the module, and the sweep returns `{0,0}` on `!isEnabled`, so nothing will ever remove the roles already on members. There is no command to clear the ledger (`clearGranted` is only reachable from `GuildMemberRemove` and the sweep). An operator who disables or uninstalls the addon is left with a permanently applied role population and no way to undo it from the UI.
- Fix: in `sweepGuild`, when disabled, run a *removal-only* pass over `listGrantedTargets` (never add), or revoke best-effort from `onUnload`. Also expose `/activityroles purge` that removes granted roles and clears the ledger — `dataLifecycle` is not a substitute.
- Effort: M
- Confidence: high
- Dedupe-key: disable-orphans-granted-roles

### F9 — Prune rules whose role was deleted
- Severity: low
- Category: bug
- Where: `lumi-addons/activity-roles/data.ts:59-81` (`loadRules` keeps unparseable-to-Discord rules), `runtime.ts:94-98` (only the ledger entry is dropped), `commands/activityroles.ts:14-16` + `ui.ts:14-16` (renders `<@&id>` for deleted roles)
- Problem: deleting a role leaves its rule rows forever. They are re-read and re-sorted on every cache load, rendered as a dead `<@&…>` mention in `/activityroles list`, and re-evaluated on every presence update. Core voiceroles handles the analogous case with a `channelDelete` listener (`modules/roles/voiceroles/index.ts:298-319`); there is no `roleDelete` equivalent here.
- Fix: add a `roleDelete` listener that deletes all matching rules (`listRules` → filter `roleId`) and invalidates the cache; also drop the ledger entries for that role.
- Effort: S
- Confidence: high
- Dedupe-key: dead-rule-role-delete

### F10 — Drop the redundant per-listener `isEnabled` guards
- Severity: low
- Category: bloat
- Where: `listeners/presence-update.ts:19`, `listeners/member-update.ts:22`, `listeners/member-add.ts:17`, `listeners/member-remove.ts:19`, `listeners/rules-list.ts:33`, `commands/activityroles.ts:329`
- Problem: the runtime already refuses to invoke a module listener or command when the module is inactive for that guild (`src/core/modules.ts:888-894`, `src/core/dispatch.ts:103`), so these six checks repeat the dispatcher's decision. Each one is a second opinion that can drift (e.g. they gate removal of stale ledger rows — see F8).
- Fix: delete the listener guards. Keep the command's own guard only if the friendly "Module Disabled" card is deliberately preferred to the core behaviour, and say so once at the top of `activityroles.ts` instead of six copies.
- Effort: S
- Confidence: medium
- Dedupe-key: redundant-isEnabled-guards

### F11 — Tests that would have caught F6/F7/F8/F9
- Severity: low
- Category: test
- Where: `lumi-addons/activity-roles/tests/runtime.test.ts` (7 cases), `tests/logic.test.ts` (11 cases)
- Problem: coverage is good on caching, coalescing, pagination and lock release, but nothing exercises the paths where the bugs live: role above the bot on the **add** path, rule deletion followed by a sweep (revocation), the disabled-module sweep, or flapping. `data.ts:87-89` (no-cache branch) and `data.ts:146-152` (corrupt `granted` record cleanup) are untested too.
- Fix: add (a) `reconcileMember` with a rule whose role fails `canManageRole` → asserts no write and one warn; (b) `deleteRule` then `sweepGuild` with a granted target → asserts `roles.remove` + ledger cleared; (c) `sweepGuild` with `modules.isEnabled → false` and a granted target (guards F8's fix); (d) reconcile twice with the same non-matching activities → asserts exactly one remove (guards F7).
- Effort: S
- Confidence: high
- Dedupe-key: activity-roles-missing-tests

### F12 — Don't share a mutable result object between reconciles
- Severity: nit
- Category: bloat
- Where: `lumi-addons/activity-roles/runtime.ts:64-69`, returned at `:77`
- Problem: `EmptyOutcome` is a module-level object with mutable arrays handed to every caller of the bot path. One caller doing `outcome.added.push(...)` (or sorting in place) would corrupt every later reconcile in the process. It is also one of three sentinel shapes in the file (`{checked:0,changed:0}` in `sweep.ts:29,42,48`, `{acquired:false}` results).
- Fix: `Object.freeze` the constant, or return a fresh object; type it `Readonly<ReconcileOutcome>`.
- Effort: S
- Confidence: high
- Dedupe-key: shared-empty-outcome

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `activity-roles/listeners/member-update.ts` (41 LOC) + `index.ts:48` | self-triggered reconcile; `presenceUpdate` + `guildMemberAdd` + sweep cover every case | low — sweep is the documented repair path |
| per-listener `isEnabled` guards (6 sites) | duplicated by core gating (`modules.ts:888`, `dispatch.ts:103`) | low — keep the command's card copy if wanted |
| `activity-roles/runtime.ts:64-69` shared `EmptyOutcome` | shared mutable singleton | none |
| `activity-roles/logic.ts:43-45` `activityTypeName` map | if F4 lands, stays; otherwise it is a 1:1 copy of the `ActivityTypeNames` index | none |
| `activity-roles/data.ts:134-243` + `runtime.ts:71-159` + `tasks/sweep.ts:24-90` | superseded by the extracted engine in F4 (~460 LOC) | medium — only after the engine exists |

## Do-not-touch

- **No counters, no windows, no thresholds.** The brief's "messages/voice per window, in-memory counters" model does not exist here; adding one would be a different feature. `granted` rows are the only per-user state and they are pruned on leave, on sweep, and on GDPR delete — growth is bounded by live matched membership.
- **"Additive-only" revocation** (`README.md:3`, `runtime.ts:120-122`): a role the member already has is never recorded in `granted`, so it is never removed. This is intentional and correct — it is what prevents the module from stripping manually assigned roles. Do not "fix" the missing ledger entry.
- **Live rules cache 30 s + immediate invalidation** (`data.ts:14-18`, `:90-96`) and **negative caching of `granted`** are deliberate; the 30 s TTL bounds cross-replica staleness after pub/sub invalidation.
- **`withCoalescedKeyLock` on the per-member key** is multi-replica-safe: it delegates to distributed `withKeyLock` (`packages/module-kit/src/lock.ts:117-133`). No in-memory-counter hazard here.
- **`listRules` `limit: 5_000`** equals `MaxLimit` in `packages/db/src/helpers/moduleData.ts:33`; the ledger sweep's `after` cursor is genuinely supported (`ModuleDataQuery.after`, same file) and covered by a test. Not a bug.
- `ActivityTypeNames` + `normalizeActivityType` exist because slash choices are strings while `ActivityType` is a numeric enum; the mapping is not redundant.
