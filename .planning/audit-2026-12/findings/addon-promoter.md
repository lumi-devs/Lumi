# addon-promoter — Promoter (self-serve "advertise us" auto-role)

Scope: `lumi-addons/promoter/**` (manifest, index, engine, data, commands, ui, 2 test files, README) + `packages/clustering/src/cachePolicy.ts`, `packages/module-kit/src/{types,lock}.ts`, `packages/db/src/helpers/moduleData.ts`, `src/core/modules.ts` | Files: 9 | LOC: 1772

## Summary (max 6 bullets)

- "Promotion" here is **not** cross-server advertising, bump reminders or invite tracking: it is a self-serve role granted for (a) a substring match in the member's **custom status** or (b) wearing the guild's native **server tag**. Audit on that basis.
- The custom-status signal is the headline feature and it is **dead in production**: the core client requests no `GuildPresences` intent and caps `PresenceManager` at 0 (`cachePolicy.ts:39-55,83`), so `presenceUpdate` never fires and `member.presence` is always null.
- No ban-risk features exist (no automated posting, no mentions/@everyone, no link handling, no external HTTP at all). The only public output is an admin-invoked panel plus a member-initiated button; log cards use `noPingCard`.
- The real risk is inverse: **any role can be configured as `promoterRoleId`**, including Administrator, and any member self-grants by typing a phrase in their status.
- Sweep is the most expensive background job in the addon set: full `members.fetch({withPresences:true})` + paged record scan per guild per interval, driven by a every-minute cron over every guild.
- Logic is otherwise clean (Components V2 only, coalesced locks, atomic `setNx` due-claim, negative caching, GDPR lifecycle present), but shares ~200 LOC of reconcile engine with `activity-roles`/`booster-roles`.

## Findings

### F1 — Stop shipping a status signal the runtime can never read
- Severity: critical
- Category: bug
- Where: `lumi-addons/promoter/index.ts:38-59`, `index.ts:70-84`, `engine.ts:46-54`, `engine.ts:255-259`, `lumi-v2/packages/clustering/src/cachePolicy.ts:39-55`, `cachePolicy.ts:83`
- Problem: `leanMemory` defaults true (`src/core/gateway.ts:8-9`), so `GuildPresences` is never requested and `PresenceManager: 0`. Therefore `presenceUpdate` never fires, `customStatusText(member.presence)` always returns `null`, and `guild.members.fetch({withPresences:true})` returns no presence data. With terms configured and `detectServerTag` on, `canConcludeAbsent` is false (`engine.ts:142`), so every member resolves to `"unreadable"`: status grants never happen and status-based revokes never happen. The module silently degrades to server-tag-only, and the README tells operators to enable an intent the core deliberately refuses.
- Fix: make the choice explicit and loud. Either delete the status signal entirely (tag-only module, `matchTerms` removed from schema/manifest/README/engine) or gate it: `onLoad`/`getConfig` must detect `client.options.intents.has(GuildPresences)` and return a durable "status matching unavailable in this deployment" state that the panel surfaces, instead of pretending. Do not enable `GuildPresences` globally to fix this.
- Effort: M
- Confidence: high
- Dedupe-key: presence-intent-promoter-dead

### F2 — Reject dangerous roles as `promoterRoleId`
- Severity: high
- Category: security
- Where: `engine.ts:56-60`, `engine.ts:161-166`, `data.ts:21-27`, `manifest.json:11-18`
- Problem: `manageableRole` only checks bot hierarchy (`canManageRole`), never what the role *is*. An admin who points `promoterRoleId` at a role with `Administrator`, `ManageGuild` or `ManageRoles` creates instant privilege escalation: every member self-grants it by putting a configured substring in their custom status (or, in tag-only setups, by wearing the tag). `@everyone` and bot-managed/integration roles are likewise accepted. IDs are unvalidated strings.
- Fix: validate at grant time (not only in the dashboard): `isSnowflake(promoterRoleId)`, reject `role.id === guild.id`, `role.managed`, and any role whose permissions intersect `Administrator | ManageGuild | ManageRoles | ManageChannels | KickMembers | BanMembers | ModerateMembers | MentionEveryone`; return a dedicated `"unsafe-role"` converge result plus a config error card in the panel and a warn log once per guild. Same guard in `dataLifecycle.deleteUserData`.
- Effort: S
- Confidence: high
- Dedupe-key: promoter-dangerous-role-selfgrant

### F3 — Rewrite the sweep to cost O(promoters), not O(members)
- Severity: high
- Category: perf
- Where: `engine.ts:234-306`, `engine.ts:255-259`, `engine.ts:271-283`, `data.ts:130-157`
- Problem: every sweep does a full `guild.members.fetch({ withPresences: true })` (HTTP + gateway member list for a 100k-member guild), then pages the whole `granted` table (1000-row pages), then runs `converge` per candidate at concurrency 5 — each `converge` = config read + `getGranted` + optional `setGranted` + `roles.add/remove` + stats `incr` + log-channel post. Because of F1 the presence half of that fetch yields nothing, so the cost is paid for no signal.
- Fix: derive candidates without touching the member list: members holding the role (`guild.roles.fetch(roleId)` → `role.members`) plus the `granted` id set, resolved via `guild.members.fetch({ user: ids })` in batches. Drop `withPresences` entirely (or only request it when the intent is present). Cap `changed` per run (e.g. 100) and stop on 429.
- Effort: M
- Confidence: high
- Dedupe-key: promoter-sweep-full-guild-fetch

### F4 — Drive sweeps from a due-queue, not an every-minute all-guild loop
- Severity: medium
- Category: perf
- Where: `engine.ts:308-346`, `engine.ts:183-187` (`cron: "*/1 * * * *"`)
- Problem: `runSweepTask` awaits `sweepIfDue` for **every** cached guild, sequentially, once a minute, forever. Each iteration is at least a config read plus a `setNx`, regardless of whether that guild is due — at 100k guilds that is ~200k Redis/config ops per minute for a job whose real interval is 10 minutes by default. Second bug in the same place: the `setNx` TTL is fixed at `sweepIntervalMinutes * 60_000` at claim time, so lowering the interval from 1440 to 1 does not take effect until the old 24h key expires.
- Fix: persist `nextDueAt` per guild and compute due guilds (`now >= nextDueAt`) with a bounded batch, re-armed on completion; or register a per-guild job through `services.scheduler` and re-register on config invalidation. At minimum re-arm the due key on config change (`invalidateTypedConfig` already runs there).
- Effort: M
- Confidence: high
- Dedupe-key: promoter-minute-cron-all-guilds

### F5 — Don't count a revoke when no role was removed
- Severity: medium
- Category: bug
- Where: `engine.ts:198-231` (esp. `engine.ts:219-230`)
- Problem: if a `granted` record exists but the member no longer has the role (staff removed it, another bot removed it, or the record outlived a role delete/re-create), the `hasRole` branch is skipped and the code still `bumpStats(..., "revokes")` and posts a "stopped promoting the server" log card. All-time revoke totals drift upward and the log channel fills with events that changed nothing.
- Fix: track `removed = false`; only call `note(..., "revokes")` and `postLog(logRevokeCard(...))` when a role removal actually happened. Silently drop the stale record otherwise.
- Effort: S
- Confidence: high
- Dedupe-key: promoter-revoke-counts-noop

### F6 — Surface sweep failures instead of returning `{checked: 0}` silently
- Severity: medium
- Category: bug
- Where: `engine.ts:238-242`, `engine.ts:255-259`, `index.ts:48-51`
- Problem: `guild.members.fetch(...).catch(() => null)` and `guilds.fetch(...).catch(() => null)` turn missing permissions, missing intents and 429s into a successful no-op sweep with zero log lines. Combined with F1 the module can be permanently non-functional in a guild with no signal anywhere. The same swallow in `presenceUpdate` (`guild.members.fetch(...).catch(() => null)`) hides a member fetch per presence event.
- Fix: log a warn with guildId and the error, and report through `observability.healthMonitor` when a sweep cannot fetch members; drop the per-presence `members.fetch` fallback (skip the event when `newPresence.member` is absent).
- Effort: S
- Confidence: high
- Dedupe-key: promoter-sweep-silent-failure

### F7 — Extract the shared role-signal reconciler into `@lumi/module-kit`
- Severity: medium
- Category: coherence
- Where: `engine.ts:103-306`, `lumi-addons/activity-roles/runtime.ts:152`, `lumi-addons/booster-roles/roles.ts:564`
- Problem: three addons implement the same converge/sweep engine (coalesced key lock → read record → compare desired state → hierarchy check → mutate role → record → counter → log) with slightly different guards. Addons cannot import siblings, so every fix in F2/F3/F5 lands 3× or lands once and drifts. Promoter's copy is the smallest and cleanest of the three.
- Fix: add `createRoleSignalReconciler(...)` to `@lumi/module-kit` owning the lock, `canManageRole`/`canManageMember` pre-check, `unsafe-role` rejection, record write-back, counter hook and bounded sweep helper; make promoter/activity-roles/booster-roles thin configs over it.
- Effort: L
- Confidence: high
- Dedupe-key: role-signal-reconciler-dup

### F8 — Test the paths that can actually break
- Severity: medium
- Category: test
- Where: `tests/promoter.test.ts:106-302`, `tests/logic.test.ts:76-92`
- Problem: tests hand-roll a 200-line `ModuleServices` mock instead of `createMockModuleServices`, and cover only cache/stat/converge/sweep-if-due. Nothing tests: the `presenceUpdate` listener, `guildMemberUpdate` tag-diff filtering, the panel button (disabled module, non-member, each `ConvergeResult` → card), `postLog` (unset channel, non-sendable channel, throw), the F5 "role already gone" branch, pagination past 1000 records, or the tag-only offline path. `logic.test.ts:89-91` pins `describeSignals(false,false) === "promotion"`, a branch production never reaches.
- Fix: replace the hand-rolled mock with `createMockModuleServices`, add cases for the button + F5 + `postLog` + >1000-record pagination, and delete the `"promotion"` fallback (it is unreachable at every call site: `engine.ts:149` and `index.ts:144` both guarantee at least one signal) together with its test.
- Effort: M
- Confidence: high
- Dedupe-key: promoter-tests-missing-paths

### F9 — Bound and validate `matchTerms`
- Severity: low
- Category: security
- Where: `data.ts:8-19`, `data.ts:63-73`
- Problem: `StringListSchema` accepts unlimited terms of any length; matching is a case-insensitive `String.includes` over every term on every presence event and every member in every sweep. A one-character term (`a`, `.`) matches almost every status and mass-grants the role to the server; 10k terms turns each presence event into a visible CPU cost.
- Fix: cap at ~50 terms, drop terms shorter than 4 chars, cap each at 100 chars, and log the rejected entries in the config panel save path.
- Effort: S
- Confidence: medium
- Dedupe-key: promoter-matchterms-unbounded

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `data.ts:85-90` (`"promotion"` fallback in `describeSignals`) | unreachable from `engine.ts:149` and `index.ts:144`; forces a "signal" string with no meaning | none |
| `tests/logic.test.ts:89-91` | asserts the unreachable fallback above | none |
| `index.ts:247-249` (`onLoad` → `return []`) | returns a disposer array it never populates; keep the method only if the contract truly requires it | none |
| `engine.ts:48-51` per-presence `members.fetch` fallback | shadow-reconcile path; the event is skipped when `newPresence.member` is absent instead | low |
| `ui.ts:109-115` `unmanagedCard`'s conditional | `config.promoterRoleId` is necessarily set when `"unmanaged"` is returned, so the else-branch copy is unreachable | none |

## Do-not-touch

- `engine.ts:317-320` `setNx` due-claim before `withTryKeyLock`: intentional double guard (cheap cross-shard dedupe, then a real lock) and unit-tested. Correct as-is.
- The `"unreadable"` result and offline exemption (`engine.ts:142-145`): deliberate, documented, and the right conservative default — fix the input (F1), not the guard.
- `"unmanaged"` non-adoption (`engine.ts:150-151`): the module must never remove a role it did not grant. Keep.
- Guild-wide `grants`/`revokes` counters with no user ids (`data.ts:44-46`): deliberate GDPR posture, not a missing dimension.
- `postLog` swallow-and-warn (`engine.ts:69-78`): a log channel misconfiguration must not block role changes. Keep the swallow, add the health signal from F6.
- The core's decision to disable presences (`cachePolicy.ts:39-55`): memory-critical at 1M guilds. Do not "fix" F1 by re-enabling the intent globally.
- Absence of automated posting / mentions / HTTP in this addon: intentional, and the reason it carries no ban risk.

## Long tail

- `data.ts:103-106,121` `services.cache?.` / `if (!services.cache)` optional-cache branches are a silent fallback (invariant 4); `cache` is only undefined when `cacheRoot` is unset, in which case the platform, not the addon, should fail.
- `engine.ts:70-72` re-fetches the log channel on every grant/revoke; use the client cache with a single fetch fallback.
- `engine.ts:288-289` `checked += 1` / `changed += 1` outside the awaited task body rely on single-threaded JS; harmless but misleading next to `mapWithConcurrency`.
- `ui.ts:40-65` panel copy hardcodes "Press the button below" even when no role is configured; show the fix-it path instead.
- `index.ts:112` button has no cooldown; every press runs a full converge (DB read/write + possible log post). `claimCooldown` is one line.
- `dataLifecycle.deleteUserData` (`index.ts:207-242`) checks `canManageRole` but not `canManageMember`, unlike `converge`.
