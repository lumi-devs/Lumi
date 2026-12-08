# mod-utility — AFK, info, nick, reminders

Scope: `modules/utility/{afk,info,nick,reminders}/**`, `modules/shared/{duration,roles,guards}.ts`, `packages/db/src/helpers/utility.ts`, `packages/db/prisma/schema.prisma` (Reminder), `packages/cron/src/index.ts`, `src/core/commandGuards.ts`, `lumi-addons/utility/**`, `agents/domains/reminders.md` | Files: 22 | LOC: 2580 (+384 helper)

## Summary (max 6 bullets)

- **No functional overlap with `lumi-addons/utility`.** The addon is `steal` + `translate` only (725 LOC); none of `afk|info|nick|reminders` is duplicated. The only collision is the *name*: addon `utility` ("Utility"/⚙️) vs core `info` module whose `displayName` is literally `"Utility"` — two modules with the same label in `/lumi`. Rename the core module to `Info` (its manifest already says `Info Commands`) and the addon to `utility-tools`.
- **`reminders` is not utility — it is its own domain.** It owns a Prisma model, two cron tasks, retry/backoff policy, retention, delivery-claim state machine and its own `agents/domains/reminders.md`. Move to `modules/scheduling/reminders/`; keep the domain doc.
- `nick` (352 LOC, 1 command), `afk` (443) and `info` (436) are each one-to-five commands; `nick`+`afk` are the same concern (display-name mutation) → merge into `modules/utility/identity/` (2 commands, 1 config). `info` stays as `modules/utility/info/`.
- Reminders delivery has two silent-data-loss bugs (recurrence dropped when cron has no occurrence ≤366 days; retention never runs for guilds the bot left) and one duplicate-send race (stale-claim keyed on `remindAt` instead of claim time).
- AFK is the only *per-message* listener here and pays a cache/DB lookup on every guild message even when nobody is AFK; its nickname prefix/restore round-trip is lossy.
- Coherence: four different config-read implementations, and `nick` reimplements the hierarchy helpers that `@lumi/module-kit` already exports with zero call sites.

## Findings

### F1 — Reject cron with no occurrence in the horizon instead of silently dropping the recurrence

- Severity: high
- Category: bug
- Where: `modules/utility/reminders/index.ts:245-271`, `modules/utility/reminders/delivery.ts:91-97`, `modules/utility/reminders/tests/cron.test.ts:28-31`
- Problem: `isValidCron` only checks field extents, so `0 0 31 2 *` (Feb 30) passes creation; `nextCronOccurrence` then returns `null`, and `markDelivered(reminder, now, null)` is read as "not recurring" → the row becomes `delivered` and the schedule vanishes. The same loss hits legitimate sparse schedules (`0 0 29 2 *` needs >366 days and returns `null`). The test suite even asserts `nextCronOccurrence("0 0 31 2 *") === null` while never asserting that `isValidCron` rejects it.
- Fix: at creation, compute `nextCronOccurrence(cron, new Date())`; reply `Invalid Cron — that schedule never (or not within 12 months) fires` when it is `null`. In `delivery.ts`, treat a `null` next occurrence as `status: "failed"` + log rather than `delivered`. Add the missing test `isValidCron("0 0 31 2 *") === false` or make `isValidCron` look ahead.
- Effort: S
- Confidence: high
- Dedupe-key: reminders-impossible-cron-silent-drop

### F2 — Stale-claim reclaim must use claim time, not `remindAt`

- Severity: high
- Category: bug
- Where: `packages/db/src/helpers/utility.ts:245-252`, `modules/utility/reminders/policy.ts:6,65-67`, `modules/utility/reminders/delivery.ts:115`
- Problem: `reclaimStale` resets `processing → pending` where `remindAt <= now - 15m`. `remindAt` is the *schedule* time, not when the row was claimed, so any reminder that is already ≥15 minutes overdue (i.e. every reminder after downtime) is reclaim-eligible one tick after it is claimed. A slow DM send or a stalled replica then gets a second claim and the user receives the reminder twice; the first sender's later `markDelivered` (`status: "processing"`) also lands on the re-claimed row, so both paths think they succeeded.
- Fix: add `claimedAt DateTime?` to `Reminder` (migration + index `[status, claimedAt]`), set it in `claim`, and make `reclaimStale` filter on `claimedAt <= staleBefore`. Clear `claimedAt` in `markDelivered`/`markRetry`/`snooze`/`cancel`.
- Effort: M
- Confidence: high
- Dedupe-key: reminder-claim-uses-remindat-as-lock-time

### F3 — Retention cleanup only visits cached guilds, and does N queries for what one query can do

- Severity: high
- Category: bug
- Where: `modules/utility/reminders/cleanup.ts:11-17`, `modules/utility/reminders/policy.ts:104-119`
- Problem: the hourly cleanup iterates `services.client.guilds.cache`, so rows belonging to guilds the bot has been removed from (or that are unavailable at that moment) are never deleted — unbounded table growth, by design. It also reads config and issues one `deleteMany` per guild, although `buildRetentionWhere` already supports `guildId === undefined` for a single global sweep. A 5k-guild deployment issues 5k config reads + 5k deletes every hour.
- Fix: delete the per-guild loop. Run one `deleteRetention(buildRetentionWhere(now, DefaultRetentionDays))` for orphan/service-wide rows plus, at most, per-guild deletes only for guilds that override `retentionDays` (there are none today → keep a single global statement keyed on a fixed 30-day default, or store retention per guild and group by distinct value).
- Effort: S
- Confidence: high
- Dedupe-key: reminder-cleanup-cached-guilds-only

### F4 — AFK nickname prefix/restore destroys the member's real nickname

- Severity: high
- Category: bug
- Where: `modules/utility/afk/index.ts:213-234`, `modules/utility/afk/index.ts:289-312`
- Problem: setting AFK writes `("${prefix}${displayName}").slice(0, 32)`, and clearing writes `stripPrefix(displayName, prefix) || null`. Three ways this corrupts the member: (a) the 32-char slice permanently truncates long names; (b) a member who never had a server nickname comes back from AFK *with* one (`"Username"` instead of `null`), which then shadows future username/global-name changes forever; (c) if the member renames themselves while AFK, the prefix is gone and the "restore" is a no-op that leaves them with no nickname at all. Nothing records the pre-AFK nickname.
- Fix: add `previousNickname String?` to `AfkEntry` and store `member.nickname` (may be `null`) before prefixing; on removal call `setNickname(previousNickname, "No longer AFK")` and delete the row. Drop `stripPrefix` from the restore path entirely.
- Effort: M
- Confidence: high
- Dedupe-key: afk-nick-restore-lossy

### F5 — AFK pays a cache/DB lookup per message per participant, always

- Severity: medium
- Category: perf
- Where: `modules/utility/afk/index.ts:240-258`, `packages/db/src/helpers/utility.ts:38-44,47-84`
- Problem: every non-bot guild message runs `getAfkConfig` + `listEntries([author, ...mentions])`. `createTieredRecordCache` L1 negative TTL is 30s, so on an active guild each chatter costs a Redis `GET` (then a DB `findMany`) roughly every 30 seconds, forever, even though virtually nobody is AFK. Nothing short-circuits when the guild has zero AFK rows, and the lookup happens before checking whether there are any mentions at all.
- Fix: maintain a per-guild AFK member set (`lumi:afk:members:{guildId}` Redis set, updated in `upsertEntry`/`deleteEntry`) and return early with one `sIsMember` (or `sCard`) call; only load entries for ids that hit. Also skip the author lookup when `mentionReply` is on and the author is not in the set.
- Effort: M
- Confidence: medium
- Dedupe-key: afk-per-message-fanout

### F6 — `reminders.enabled` is a second enablement switch, and its guard is unreachable

- Severity: medium
- Category: coherence
- Where: `modules/utility/reminders/index.ts:57-67`, `modules/utility/reminders/config.ts:8`, `modules/utility/reminders/manifest.json:21-28`, `modules/utility/reminders/delivery.ts:123,130`, `src/core/commandGuards.ts:130-141`
- Problem: enablement truth is `GuildModule`, and `runCommandGuards` already rejects disabled modules with the same "Module Disabled" copy — so `requireReady`'s `services.modules.isEnabled` branch is dead code (the canvas is already blocked). On top of that, config key `enabled` silently suppresses *delivery* while the commands still work, which is exactly the "dual-track enablement" the invariants forbid.
- Fix: delete the `isEnabled` block (`index.ts:57-67`) and delete the `enabled` config field from `ReminderConfigSchema`, the manifest and `agents/domains/reminders.md`; delete the `config?.enabled` check in `delivery.ts:130` (module state already gates the task).
- Effort: S
- Confidence: high
- Dedupe-key: module-enabled-config-dual-track

### F7 — Four config-read implementations; `nick` throws on malformed config

- Severity: medium
- Category: coherence
- Where: `modules/utility/nick/index.ts:29-39`, `modules/utility/afk/index.ts:54-116`, `modules/utility/reminders/config.ts:18-45`, `modules/utility/info/index.ts:23`, `packages/module-kit/src/helpers.ts:74`
- Problem: the same read has four shapes — a hand-rolled 60-line LRU+TTL map (afk), a bare `Schema.parse` that throws a `ZodError` into the command handler (nick — one bad admin write disables the whole command), a `safeParse`+defaults wrapper (reminders), and an empty schema (info). `readTypedConfig` in `@lumi/module-kit` already does the safe variant and no module uses it.
- Fix: delete `getAfkConfig`'s private cache and `readReminderConfig`, and call `readTypedConfig({ services, guildId, key, schema })` in all four modules; delete `UtilityConfigSchema`/`config` from `info`. Add the module's TTL need (afk: 15s) as an option on `readTypedConfig` if it is not already cached there.
- Effort: M
- Confidence: high
- Dedupe-key: config-read-four-ways

### F8 — `nick` self-rename skips the permit its own setting promises, and has no cooldown

- Severity: medium
- Category: bug
- Where: `modules/utility/nick/index.ts:114-125`, `modules/utility/nick/manifest.json:12-18`
- Problem: the manifest documents `allowSelfNick` as "Let members **with the `mod.nick` permit** change their own nickname", but the self branch never calls `hasNickPermit` — when an admin flips it on, every member can rename themselves. No `cooldownSeconds`/`concurrency` is declared either, so a moderator can spam renames and hit Discord's per-member nickname rate limit, which surfaces as the generic "Discord did not allow that nickname change."
- Fix: gate the self branch on `hasNickPermit` (or change the manifest copy to "every member", pick one). Add `cooldownSeconds: 5` to the command definition.
- Effort: S
- Confidence: high
- Dedupe-key: nick-self-permit-bypass

### F9 — `nick` reimplements hierarchy logic that `@lumi/module-kit` exports

- Severity: medium
- Category: bloat
- Where: `modules/utility/nick/hierarchy.ts:1-33`, `modules/utility/nick/index.ts:44-49,213-269`, `packages/module-kit/src/helpers.ts:224`
- Problem: `hierarchy.ts` (33 LOC + its own test-less decision type), `topRolePosition`, and the hand-rolled bot-hierarchy block at `index.ts:252-257` are a third copy of role-hierarchy math; `@lumi/module-kit`'s `canManageMember` has **zero call sites in the whole repo**. The manual variant also special-cases the bot owner only via `target.id !== guild.ownerId`, while `canManageMember` additionally blocks bot members and returns user-facing reasons.
- Fix: delete `hierarchy.ts`, `topRolePosition` and the `me.permissions`/`botHighest` block; use `canManageMember(guild, target, me)` for actor-vs-target and bot-vs-target in one call, and `findMissingPermissions(me, [ManageNicknames])` for the bot check.
- Effort: S
- Confidence: high
- Dedupe-key: nick-hierarchy-reimpl

### F10 — `info` is mislabelled, carries a dead config, and bypasses the component registry

- Severity: medium
- Category: coherence
- Where: `modules/utility/info/index.ts:23,377-414,416-426`, `modules/utility/info/manifest.json:3-10`
- Problem: module `name: "info"` but `displayName: "Info Commands"` in the manifest and `"Utility"` in code — the dashboard and `/lumi` show different labels, and `"Utility"` duplicates the addon module of the same name. `UtilityConfigSchema = z.object({})` + `configFields: []` is dead config plumbing. The avatar button is handled by an `interactionCreate` listener with a manual `customId.startsWith` match instead of `ModuleDefinition.components`/`ComponentRegistry`, so it is the only module here that does not participate in prefix-sorted component dispatch.
- Fix: set `displayName: "Info"` in both places; delete `UtilityConfigSchema`, `config`, the `onLoad`/`onUnload` log-only hooks; move the avatar button into `components: [{ customIdPrefix: "utility:avatar:", handle }]`.
- Effort: S
- Confidence: high
- Dedupe-key: info-module-metadata-mismatch

### F11 — Delete `reminders/duration.ts` and the test-only due-selection helpers

- Severity: low
- Category: bloat
- Where: `modules/utility/reminders/duration.ts:1-17`, `modules/utility/reminders/tests/duration.test.ts:4,47-52`, `modules/utility/reminders/policy.ts:31-56`, `modules/utility/reminders/tests/policy.test.ts:1-60`
- Problem: `duration.ts` adds nothing but a max constant and a message, and it re-exports a throwing `parseDuration` under the same name as `modules/shared/duration.ts`'s null-returning `parseDuration` — a footgun for any importer. Its `formatDuration` re-export is used only by its own test (production `ui.ts` uses Discord `<t:>` timestamps). Likewise `isDue`/`selectDueReminders`/`isActiveStatus` are used only by `policy.test.ts`: real delivery filters in SQL via `buildDueWhere`.
- Fix: delete `duration.ts`; call `parseDurationStrict(input, MaxReminderDurationMs, "…one year ahead.")` at `index.ts:233,378` and import `DurationParseError` from `../../shared/duration.js`. Move the `MaxReminderDurationMs` constant next to the call. Delete `isDue`, `selectDueReminders`, `isActiveStatus` and the corresponding tests; keep `buildDueWhere`/`nextRetry`/`retryDelayMs`/retention tests.
- Effort: S
- Confidence: high
- Dedupe-key: reminders-duration-shim

### F12 — `info` gaps: cache-only member lookup, force-fetch banner, dead avatar branches, inconsistent privacy

- Severity: low
- Category: ui
- Where: `modules/utility/info/index.ts:38-58,103-105,140-161,163-167`
- Problem: `whois` reads `guild.members.cache.get(...)` with no fetch, so on a cache miss the card silently omits **Joined Server** and **Roles** instead of saying "unknown" — and it is the one card that is not ephemeral while `avatar` for others is, so a whois on any member is posted publicly. `banner` force-fetches the user from the API on every invocation (`{ force: true }`) for a field that rarely changes. `buildAvatarCard`'s `avatarUrl ? … : …` branches and `headerImages: reveal && avatarUrl ? … : undefined` are dead: `displayAvatarURL()` always returns a string, and the button handler's `user.avatar ? … : null` is the only reachable null.
- Fix: `await guild.members.fetch(target.id).catch(() => null)` in `whois`, add an explicit "Not cached"/"Left the server" line, and make whois ephemeral (or add a `public` option) to match avatar. Drop `force: true` in `banner` and keep the existing "No Banner" card. Type `avatarUrl` as `string` and delete the null branches.
- Effort: S
- Confidence: high
- Dedupe-key: info-whois-cache-miss

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `modules/utility/reminders/duration.ts` | 17-line shim over `parseDurationStrict`; shadows shared `parseDuration` | none — call site rewrite is 2 lines |
| `modules/utility/reminders/policy.ts:31-56` (`isDue`, `isActiveStatus`, `selectDueReminders`) | test-only; production filters in SQL | none, remove the 3 tests with them |
| `modules/utility/reminders/index.ts:57-67` | unreachable module-disabled branch (guards already ran) | none |
| `modules/utility/reminders/config.ts:8` `enabled` + manifest field + docs row | second enablement source of truth | low — admins who used it must use `/lumi` toggle |
| `modules/utility/nick/hierarchy.ts` | duplicate of module-kit `canManageMember` | none |
| `modules/utility/info/index.ts:23` `UtilityConfigSchema` | empty schema, no fields | none |
| `modules/utility/*/manifest.json` `capabilities` blocks (afk/info/nick/reminders) | `provides: ["utility.afk"]` etc. have no consumer anywhere; the modules never call `capabilities.provide` | low — confirm manifest→registry wiring is not relied on by a dashboard page |
| `modules/utility/*/index.ts` `onLoad`/`onUnload` log-only hooks (afk 365-372, info 427-433, nick 310-316, reminders 478-484) | pure `logger.info` boilerplate except afk's cache clear | none if the hook is optional; keep afk's clear via the cache dispose |

## Do-not-touch

- `afk`'s removal cooldown living in Redis (`lumi:afk:cd:removal:*`, `packages/db/src/helpers/utility.ts:113-134`) is correct for multi-replica; do not "simplify" it into the in-process config map.
- The AFK in-process config map (15s TTL, 2k cap) is intentional and acceptable *if* F7's rewrite keeps a short TTL — do not add a per-message config DB read.
- `reminders`' `status` string machine (`pending|processing|retry:N|delivered|cancelled|failed`) predates `policy.ts` and is asserted in docs; do not replace with a Prisma enum in this pass (cross-slice: `packages/db`).
- DM-first with channel fallback and the `retry:1/retry:2` backoff (5/10 min, 3 attempts total) matches `agents/domains/reminders.md`; the doc is right, only the `*/60` cron line (actual `0 * * * *`) is stale.

## Long tail

- `whois`/`banner` print `user.tag` (`info/index.ts:111,120,122,143`) — deprecated form in discord.js v14+; use `username` and `globalName`.
- AFK mention card replies to *every* message from a mentioner but `break`s after the first AFK mention (`afk/index.ts:322-339`) — second mentioned AFK user is silently skipped; either reply for all or document it.
- `sanitizeAfkReason` truncates to `maxReasonLength` at *write* time using the current guild config (`afk/index.ts:187`), so lowering the limit later rewrites existing reasons on read; store the raw reason.
- `/remind list` silently caps at 25 while `maxPerUser` allows 100 (`store.ts:32`, `helpers/utility.ts:151`) — no "showing 25 of N".
- `reminderSnoozedCard(resolved.reminder, nextAt)` echoes the *stale* reminder object; harmless today, but it also means snoozing a recurring row keeps showing the old cron with no note that the repeat schedule is unaffected.
- No tests at all for `afk`, `info`, `nick` (0 test files in three modules); the highest-value missing cases are F4's nickname round-trip and F8's self-permit branch.
