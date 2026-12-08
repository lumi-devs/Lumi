# mod-moderation — Moderation core + Logging module

Scope: `modules/moderation/mod/**`, `modules/logging/logs/**`, plus the call sites they depend on (`modules/shared/{replies,roles,lock,security}.ts`, `packages/db/src/helpers/moderation.ts`, `src/core/{dispatch,modules,ConfigService,moduleConfig}.ts`, `src/admin/panel/{moduleSettings,escalation,moduleActions}.ts`, `src/core/commandGuards.ts`) | Files: 19 | LOC: ~3179

## Summary (max 6 bullets)

- Mass operations (`ban`, `kick`, `lockdown`) do all Discord/DB work before the first `reply()`, so a 10-target command almost always blows the 3s interaction window; nothing defers.
- The Discord action always happens *before* the case row, and both share one `try`; a failed DB insert both loses the case and reports the (successful) punishment as failed.
- `mod` and `automod` are two parallel punishment stacks: automod timeouts/quarantines/bans create **no** moderation cases and are invisible to `/cases` and to warn escalation.
- Warns are append-only: no `/unwarn`, no case edit, no expiry sweep — `countActive(warn)` only grows, and `moderation.update`/`amend` are dead code. Timeout `expiresAt` is written but never consumed, so cases show ACTIVE forever.
- Logging is a fire-and-forget per-message HTTP send with no batching or rate-limit awareness, drops events when the log channel is not in cache, never handles `messageDeleteBulk`, and contains no moderation events at all despite claiming "moderation logging".
- The 183-line `/logging` command duplicates the generic admin-panel config editor for the exact same five `configFields`; the module's own 15s config cache is the 5th hand-rolled copy in `modules/`.

## Findings

### F1 — Defer before mass ban/kick/lockdown, or the reply is lost
- Severity: high
- Category: bug
- Where: `modules/moderation/mod/commands/ban.ts:77-118`, `modules/moderation/mod/commands/kick.ts:66-105`, `modules/moderation/mod/commands/channel.ts:122-150`
- Problem: The reply is only sent after the whole loop (per target: `members.fetch` + ban + 2-query case insert) or after every channel overwrite in `/lockdown`. With `maxTargets` at its default of 10 this routinely exceeds Discord's 3s acknowledgement window, and `src/core/dispatch.ts` has no auto-defer, so moderators get "Unknown interaction" after the bans already happened.
- Fix: call `await interaction.deferReply({ flags: MessageFlags.Ephemeral })` as the first line of each of these three commands and replace the final `interaction.reply(...)` with `editReply(cardMessage(...))` (`replyError` already handles the deferred path).
- Effort: S
- Confidence: high
- Dedupe-key: mod-mass-op-no-defer

### F2 — Create the case atomically with (or after) the action, and never conflate the two failures
- Severity: high
- Category: bug
- Where: `modules/moderation/mod/commands/ban.ts:94-113`, `modules/moderation/mod/commands/kick.ts:85-100`, `modules/moderation/mod/commands/timeout.ts:56-68`, `modules/moderation/mod/commands/softban.ts:43-86`
- Problem: `guild.members.ban()` succeeds and then `helpers.moderation.create()` throws inside the same `try`; the `catch` reports `❌ … — <db error>` while the user *is* banned (or kicked/timed out), and no case exists. A moderator reading the failure will retry and double-punish. `/softban` is worse: the user is banned and the report says "Softban failed".
- Fix: split the two awaits. Run the Discord call, then wrap the case insert in its own `try/catch` with one retry; on insert failure still emit a success line plus `case not recorded — <err>` and log at error level. Alternatively insert the case first with `active: true` and flip it to a "failed" metadata flag if the Discord call rejects.
- Effort: M
- Confidence: high
- Dedupe-key: mod-case-after-action

### F3 — `/lock` + `/unlock` are not reversible and silently widen permissions
- Severity: high
- Category: bug
- Where: `modules/moderation/mod/commands/channel.ts:33-37`, `modules/moderation/mod/commands/channel.ts:124-128`
- Problem: Lock writes `SendMessages: false` (an explicit deny on `@everyone`), unlock writes `SendMessages: null`, which *deletes* the overwrite bit rather than restoring the prior state. On any channel that already denied SendMessages for `@everyone`, `/unlock` grants SendMessages. `/lockdown` has no inverse command at all, so undoing it requires per-channel `/unlock` and hits exactly this bug in bulk.
- Fix: capture the pre-lock overwrite (`permissionOverwrites.resolve(guild.roles.everyone)?.allow/deny`) into module data keyed by channel before writing, and have `/unlock` restore that exact allow/deny (delete only if there was none). Add `/unlockdown` that restores every channel recorded by the last lockdown, or make `/lockdown` return an action row with an "Undo" button handled by a `components` entry.
- Effort: M
- Confidence: high
- Dedupe-key: mod-unlock-overwrite-reset

### F4 — Automod/security punish without cases and reimplement quarantine
- Severity: high
- Category: coherence
- Where: `modules/security/automod/index.ts:249-290`, `modules/security/automod/index.ts:405-470`, `modules/shared/security.ts:192-267`
- Problem: `timeoutMember()` and `applyResponse()` call `member.timeout` / `guild.bans.create` / `member.roles.set` directly and never touch `services.helpers.moderation`, so automod timeouts, bans and quarantines produce zero cases. `/cases <user>` and the warn-escalation counter therefore miss every automated punishment, and `applyQuarantineRoles` is a second copy of `applyQuarantine` (helpers.ts:364) with different preservation rules.
- Fix: make `@lumi/db`'s `helpers.moderation.create` the single punishment entry point: automod creates a case for each applied action (moderatorId = bot id, `metadata.automatic: true, source: "automod"`), and delete `modules/shared/security.ts:192-227` in favour of a `@lumi/module-kit` `applyQuarantine` (lifted out of `mod/helpers.ts`) plus a shared `punishMember()` that takes an action enum.
- Effort: L
- Confidence: high
- Dedupe-key: automod-no-cases

### F5 — Warnings and timeouts are permanent records; no way to clear or expire them
- Severity: medium
- Category: bug
- Where: `modules/moderation/mod/commands/warn.ts:70-75`, `modules/moderation/mod/commands/case.ts:25-101`, `packages/db/src/helpers/moderation.ts:99-132`
- Problem: `countActive(warn)` counts every warn row ever created and nothing ever sets `active = false`, because there is no `/unwarn`, `/case edit`, or `/case close` command. `moderation.update` and `moderation.amend` (`packages/db/src/helpers/moderation.ts:94-113`) are called by nothing in the repo. `timeout.ts:66` stores `expiresAt`, but no sweeper closes expired timeout cases, so `/case` shows `ACTIVE` for a timeout that ended weeks ago.
- Fix: add `/warn remove <id|user>` (close the case) and `/case edit <id> reason:`, wire them to `moderation.amend`, and add a `timeout-expiry` task next to `vcmuteExpiryTask` that closes cases whose `expiresAt` has passed (or delete `duration`/`expiresAt` if timeouts are intentionally never reconciled).
- Effort: M
- Confidence: high
- Dedupe-key: warn-never-closable

### F6 — Logging sends one HTTP message per event with no batching or rate-limit budgeting
- Severity: medium
- Category: perf
- Where: `modules/logging/logs/index.ts:253-276`, `modules/logging/logs/index.ts:345-407`, `modules/logging/logs/services.ts:22-29`
- Problem: Every guild message (and every voice state change, including bots' VC joins/leaves) produces one awaited `channel.send`. Discord allows ~5 messages/5s per channel, so a busy guild permanently back-pressures into discord.js's REST queue: unbounded memory growth, `trackInFlight` never drains on unload, and logs arrive minutes late (useless for moderation). There is no coalescing, sampling, or per-guild budget.
- Fix: buffer in-process per log channel and flush a digest card ("N messages in #channel", last K entries) on a 5s unref'd timer, with a hard cap (e.g. 20 entries/card, drop the middle). Skip `member.user.bot` in the voice listener. This needs no new package.
- Effort: M
- Confidence: high
- Dedupe-key: logs-unbatched-send

### F7 — Log events are silently dropped for uncached channels and bulk deletes
- Severity: medium
- Category: bug
- Where: `modules/logging/logs/services.ts:13-20`, `modules/logging/logs/index.ts:315-343`
- Problem: `sendLog` only looks in `client.channels.cache`; if the configured log channel isn't cached (thread, fresh shard, channel just created) the log is discarded with no fetch fallback and no log line. And there is no `messageDeleteBulk` listener, so `/purge` — the one action that destroys the most evidence — emits `MESSAGE_DELETE_BULK` only and produces **zero** delete logs. Partial deletes log `*No content*` / "Unknown (uncached)".
- Fix: in `sendLog`, fall back to `await client.channels.fetch(channelId)` once and cache it; add a `messageDeleteBulk` listener that logs `count`, channel and the cached ids; for partial messages reuse the audit-log entry (`GuildAuditLogsEntry` type 72) instead of printing "Unknown".
- Effort: S
- Confidence: high
- Dedupe-key: logs-cache-only-channel

### F8 — The modlog pipeline exists in core but no module feeds it; the `provides` capabilities are inert
- Severity: medium
- Category: coherence
- Where: `modules/logging/logs/index.ts:413`, `modules/logging/logs/manifest.json:52-57`, `modules/moderation/mod/manifest.json:47-53`, `src/core/modules.ts:276-300`
- Problem: `logs` advertises "Message, edit, delete, voice, and moderation logging" but registers no moderation event source; `mod` registers no `modlog.registerCaseType` and never calls `services.modlog.createCase`, and no module in `modules/` calls `services.modlog` at all — so `/cases` is the only surface a case ever appears on. Meanwhile 26 manifests declare `capabilities[].provides` (e.g. `moderation.cases`, `logging.channels`) that nothing registers or consumes.
- Fix: pick one pipeline: either (a) delete `modlog` from `@lumi/module-kit` + `src/core/modules.ts` + both manifests and delete "moderation logging" from the description, or (b) keep it, have `mod` call `services.modlog.createCase` for every kind and have `logs` add a `logChannelId` for case events. Given the removal directive, (a) is the smaller surface; register nothing and drop the unused `capabilities` blocks from all manifests.
- Effort: M
- Confidence: medium
- Dedupe-key: logs-missing-modlog-pipeline

### F9 — Delete the `/logging` command; the panel already edits those five fields
- Severity: medium
- Category: bloat
- Where: `modules/logging/logs/index.ts:69-251`
- Problem: 183 lines implementing set/remove/ignore/unignore/view of exactly the five `configFields` the admin panel renders generically (`src/admin/panel/moduleSettings.ts:55-96` already supports `channel` and `multi-channel` pickers, and `src/admin/panel/moduleActions.ts` writes the same `settings.logs` object). Under the removal directive this is a duplicate surface with its own permit (`admin.config`) and its own dead branches (`if (!key) return;` at lines 152 and 170 can never fire for the declared choices, and would hang the interaction if it did).
- Fix: delete `loggingConfigDef` and remove it from `commands: []`; keep only `isLoggingEnabled`/`getLoggingConfig`. Operators configure via `/lumi → Logging`.
- Effort: S
- Confidence: high
- Dedupe-key: logging-cmd-duplicates-panel

### F10 — Remove `setAutocomplete(true)` from every `reason` option (no handler exists)
- Severity: low
- Category: bloat
- Where: `modules/moderation/mod/commands/ban.ts:37`, `kick.ts:36`, `timeout.ts:31`, `softban.ts:23`, `quarantine.ts:32`, `voice.ts:157`
- Problem: Six slash options advertise autocomplete, but none of these commands defines an `autocomplete` handler; `src/core/dispatch.ts:99-115` falls through to `respond([])`, so the client shows a permanent empty picker. It is dead configuration, not a feature stub.
- Fix: delete the six `.setAutocomplete(true)` calls. If canned reasons are wanted, add one `autocomplete` handler fed by a shared reason list and reuse it in all six.
- Effort: S
- Confidence: high
- Dedupe-key: dead-autocomplete-reason

### F11 — Warn escalation silently falls through to ban for unknown actions
- Severity: low
- Category: bug
- Where: `modules/moderation/mod/commands/warn.ts:75`, `modules/moderation/mod/commands/warn.ts:110-163`
- Problem: The chain is `if quarantine … else if timeout … else if kick … else { ban }`, so any action value that reaches here but isn't one of those three bans the member. `asThresholds` (`config.ts:40-47`) filters unknown actions today, so this is only reachable via a future action or a config written directly — but it is exactly the silent fallback the invariants ban, on the most destructive action.
- Fix: change the final branch to `else if (threshold.action === "ban")` and add an `else` that sets `autoAction = "no action matched"`; make the switch exhaustive over the `WarnAction` union so a new action is a compile error.
- Effort: S
- Confidence: high
- Dedupe-key: warn-escalation-else-ban

### F12 — Mass-ban/kick `users` option silently discards mentions
- Severity: low
- Category: bug
- Where: `modules/moderation/mod/helpers.ts:50-61`
- Problem: The `users` string option is split on whitespace and filtered with `isSnowflake`, which rejects `<@123>`/`<@!123>`. Pasting mentions (the natural interaction) yields an empty target list and "Specify at least one user", with no hint that IDs are required.
- Fix: extract ids with the existing `parseRoleIds`-style regex (`/\d{17,20}/g` in `modules/shared/roles.ts`) before `isSnowflake`, or replace the string option with a `user` option that accepts multiple via `addUserOption` + a repeatable pattern.
- Effort: S
- Confidence: high
- Dedupe-key: ban-users-mention-parse

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `modules/moderation/mod/constants.ts:1-3` | Two constants with the identical value `"mod"`; `ModerationConfigKey` and `ModerationModuleName` are literally interchangeable at every call site | low — inline `"mod"` in the 4 importers |
| `modules/moderation/mod/helpers.ts:344-346` + write at `:418-420` | `quarantineCacheKey` is a byte-for-byte copy of `modules/shared/security.ts:21-23`, is written by both modules and **read by nothing**; `RedisKeys.quarantine` (`packages/redis/src/keys.ts:35`) is a third, differently formatted, unused builder | low — delete both copies and the two writes; no reader exists |
| `modules/moderation/mod/helpers.ts:74-82` | `RankedActor` and `RankedTarget` are identical interfaces used only by `canActOnRanks` | low — collapse to one |
| `modules/moderation/mod/helpers.ts:138-143` | `getDeleteDays` clamps to 0..7 while the option already declares `setMinValue(0).setMaxValue(7)` | low |
| `modules/moderation/mod/commands/voice.ts:27` | `cancelScheduledUnmute` exported but only called inside the same file | low |
| `modules/moderation/mod/helpers.ts:394-398` (preserve `role.position >= botHighestPosition`) and `quarantine.ts:166-174` | Unreachable in practice: every caller has already verified `member.manageable`, which implies all target roles sit below the bot's top role, so this arm never contributes an id | low — but keep the `managed`/booster arms |
| `modules/logging/logs/index.ts:69-251` (F9) | Duplicates the panel's config editor | medium — removes the slash-command surface |
| `packages/db/src/helpers/moderation.ts:94-113` (`update`, `amend`) | No caller anywhere in `src/`, `modules/`, `packages/` (F5); either wire `/case edit` or delete | low |
| `modules/logging/logs/config.ts:16-45` local cache | Fifth hand-rolled `Map` L1 cache (`leveling`, `voiceroles`, `afk`, `tempvc`, `logs`); `ConfigService` already caches with pub/sub invalidation, so this exists only to skip a zod parse | medium — replace with one `readCachedModuleConfig` helper in `@lumi/module-kit` |

## Do-not-touch

- `modules/logging/logs/services.ts` bot filter plus `message.author.bot` checks are what prevent the log channel's own bot messages from re-triggering `messageCreate` — removing either creates an infinite log loop.
- `modules/logging/logs/format.ts` fence-escalation is deliberate: it prevents message content from breaking out of the code fence (a mention/format injection). The tests in `tests/format.test.ts` pin that behaviour.
- `Timeout` uses 40320 minutes and case `duration` seconds — the mismatch between `duration * 60` and `duration * 60 * 1000` is intentional (DB stores seconds, Discord takes ms). Same for the escalation panel (`src/admin/panel/escalation.ts` serializes seconds).
- `voice.ts` chunked `setTimeout` at `MaxTimeoutMs` is required because Node cannot schedule >~24.8 days in one timer; the `unref()` is intentional so the process can exit.
- `Member.voice.setMute` legitimately needs no role-hierarchy check (MuteMembers permission only), so the missing `botCheck` in `vcmute`/`unvcmute` is not a bypass.
- `mod`'s `casesPaginationListener` intentionally bypasses the `components` registry because buttons carry no module `requiredPermit`; it re-checks `modules.isEnabled` and `canRunModPermit` itself. Moving it into `components` would be cleaner but is not a security hole today.

## Long tail (one-liners)

- `ban.ts:110` / `kick.ts:97`: `errorMessage(e)` is surfaced raw to end users (can leak internal strings/IDs); map to a generic line + trace id like `deliverErrorCard` does.
- `softban.ts:46`: `Softban: ${reason}` can push the audit reason past Discord's 512-char cap (reason option allows 512) → the unban 400s into the "Partial softban" path; `.slice(0, 512)` after prefixing.
- `case.ts:39` and `case.ts:205`: `/case` and `/cases` have no `guildOnly`/`dmPermission: false` and use `interaction.guildId!`; a DM invocation sends `null` to Prisma.
- `note.ts:54`: `metadata: { type: "note" }` duplicates the `kind` → `type` mapping in `packages/db/src/helpers/moderation.ts:4-22`; no reader of `metadata.type`.
- `voice.ts:107-111`: the expiry sweep lists with `limit: 200` and no `after` cursor, so a busy multi-guild head of the ordering can starve later records forever; loop with the cursor or add a `expiresAt <= now` filter.
- `voice.ts:43-62`: two expiry mechanisms (in-process timer + 1-minute cron) for one state; keep the persisted sweep and drop the timers (or vice versa) — currently both run and race on the same case close.
- `warn.ts` / `kick.ts` / `timeout.ts`: sanctioned users are never notified (no DM anywhere in `mod`, no `createDM`), so every action is invisible to its target. Add one best-effort DM helper with a swallowed rejection.
- `purge.ts:64-86`: fetches exactly `amount` messages *then* filters, so `/purge amount:100 user:@x` deletes far fewer than requested with no "scanned N / matched M" feedback, and pinned messages vanish silently from the count; page backwards with `before:` until `deleted + skipped >= amount`, or state the scanned/matched split in the card. There is no `/prune` (per-user, no-pin-filter) at all — either add one or document `/purge` as the only path.
- `helpers.ts:78-82` + `case.ts:113-125`: `/cases` issues `count` + `list` + per-row `users.cache.get` (no fetch), so moderators render as raw IDs after a restart; batch-fetch moderators once per page.
- `packages/db/src/helpers/moderation.ts:55-93`: every case insert costs a `findFirst` max-scan plus the insert and a 5-attempt P2002 loop; a per-guild sequence row (or `SELECT max` with `SERIALIZABLE`) removes the double round-trip and the retry storm under `/ban 10`.
- CROSS: `src/admin/panel/moduleActions.ts:417-422` hardcodes `config.quarantineRoleId` into the *generic* escalation editor, coupling core UI to the `mod` config shape; expose a field-level `requiredConfigKeys` in the manifest instead.
- CROSS: `src/core/moduleConfig.ts:16-22` ignores its `moduleName` argument entirely, so `getModerationConfig`'s `services.moduleName ?? ModerationConfigKey` (`mod/config.ts:72-76`) and the same pattern in `logs/config.ts:66-70` are no-ops; two modules with the same config key silently share storage.
- CROSS: `ConfigService.read` (`src/core/ConfigService.ts:63-71`) `structuredClone`s the *entire* guild settings object on every `get`; the hot message path in `logs` needs one key, so clone-on-read should be per-key.
