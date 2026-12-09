# Moderation

Module: `mod` (`modules/moderation/mod`). Case-backed moderation with bans,
kicks, timeouts, warnings, notes, purge, channel lock/lockdown, softban,
quarantine, voice mute, appeals, audit-log reconciliation, case search/archive,
and `/mywarnings`.

## Cases: one creation path

Every moderation case is created through `services.modlog.createCase`
(`ModuleModlogService`). Commands and warn escalations call the shared
`recordCase` helper (`modules/moderation/mod/helpers.ts`), which:

- retries the write once, then logs the failure;
- returns the created `ModlogCaseRecord` on success;
- stores non-note reasons in the guild's recent-reason list.

Do not call `services.db.moderation.create` from module code. A command whose
only effect is the case (for example `/warn add` or `/note`) fails when the case
cannot be recorded, instead of reporting success without a case.

`services.modlog.createCase` accepts `durationMs`, `expiresAt`, `channelId`,
`messageId`, and `metadata`, so case links and timeout expiries are preserved.
Built-in action names (`ban`, `kick`, `timeout`, `warn`, `note`, `softban`,
`quarantine`, `unquarantine`, `voice`, `unvoice`, plus `unban`) map to the
moderation case repository; other action names get a custom case type.

## Case closure

Closures go through `services.modlog.closeCase({ guildId, caseId, reason })`,
which flips `active` to `false` and posts a `Case #N closed` card to the guild's
modlog channel (`security.logChannelId`). It scopes the lookup by guild, so a
case id from another guild is never closed. `expiresBefore` is an optional
guard used by the timeout sweep: the close is skipped when the case's
`expiresAt` moved past that instant between listing and closing.

The timeout expiry task (`*/5 * * * *`) calls
`closeExpiredTimeoutCases` (`modules/moderation/mod/timeouts.ts`), which lists
expired timeout cases through `services.modlog.listExpiredCases` and closes
each one individually. Closing each case is what makes expiries visible in the
modlog. A renewed timeout creates a new case and closes the previous active
timeout case first; because the sweep only closes cases whose own `expiresAt`
has passed, an old expiry cannot close the renewed case.

## Reason autocomplete

Ban, unban, kick, warn add, timeout, softban, quarantine, and VC mute enable
autocomplete on their `reason` option. The handler is
`reasonAutocomplete` (`modules/moderation/mod/reasons.ts`). It returns the
guild's recent distinct reasons (newest first, bounded to 25, stored in
`module_data` under the guild scope) filtered by the typed query. Notes do not
feed the list. No regular expression is built from user input.

## Permissions and cooldowns

Commands declare the bot permissions they need so the dispatcher reports a
missing permission card before Discord rejects the action:

| Command                  | `botPermissions`  |
| ------------------------ | ----------------- |
| ban, unban, softban      | `BanMembers`      |
| kick                     | `KickMembers`     |
| timeout                  | `ModerateMembers` |
| quarantine, unquarantine | `ManageRoles`     |
| vcmute, unvcmute         | `MuteMembers`     |
| purge                    | `ManageMessages`  |
| lock, unlock, lockdown   | `ManageChannels`  |

Cooldowned commands reply with the remaining time as a Discord relative
timestamp. When execution throws, slash dispatch clears the cooldown this
invocation started, so a failed command does not lock the user out. Concurrency
releases still run in `finally`.

## Appeals

`/appeal` lets a member open an appeal for one of their own active, non-archived
punishment cases (ban, kick, timeout, quarantine, voice mute, softban; warns and
notes are not appealable). With no option it lists eligible cases in a select
menu; with `case:<id>` it opens the reason modal directly. Submitting the modal creates a
private thread in `appealChannelId` and posts a summary card with Uphold /
Reduce / Revoke buttons.

- One open appeal per case. A decided appeal cannot be reopened.
- `appealCooldownHours` is a per-member cooldown (0 disables it), stored in
  `module_data` under the guild scope with a TTL.
- `appealsEnabled` defaults to true; without `appealChannelId` the command
  reports that appeals are not configured.
- Decisions require the `mod.manage` permit and run under a per-case lock, so a
  repeated click returns the stored decision without reversing twice.

- Revoke and reduce reverse the punishment where Discord allows it: unban,
  remove timeout, restore quarantine roles from `metadata.oldRoles`, or un-mute
  voice. Reduce additionally records a `warn` case; uphold leaves the case
  active. Decisions write `metadata.appeal` on the case and close it through
  `services.modlog.closeCase` for revoke/reduce, which posts the outcome card.
- Appeal state lives in `module_data` (`appeal:<caseId>`); cases remain the
  source of truth for the punishment itself.
- Private threads are only visible to the appellant and staff with **Manage
  Threads** in the appeals channel.

## Audit-log reconciliation

The `audit-reconcile` task (`*/15 * * * *`) runs only for guilds with
`reconcileEnabled`. It reads the last `reconcileWindowMinutes` of audit entries
(ban, kick, timeout, quarantine role add), skips bot targets, and compares them
with recent cases for the same targets. It reports three drift kinds to the core
modlog channel (`security.logChannelId`):

- action without a case;
- case without a matching action;
- executor mismatch (case moderator differs from the audit executor).

Drift is deduplicated per run and capped for the report. The task never mutates
cases. Recently recorded cases are journaled in `module_data`
(`reconcile-cases`, bounded) so "case without action" also covers cases whose
target never appears in the audit log.

## Case search, archive, and history

`/case search` requires a target user and accepts moderator, type, active,
date-range (`from`/`to`), archive, and page filters. It scans that user's cases
through `listForTarget` in bounded pages and filters/paginates in memory, then
stores the filter session in `module_data` so the pager keeps working. There is
no guild-wide case listing in `@lumi/db.moderation`, so a target is required.

`/case archive` and `/case unarchive` write `metadata.archived` (plus
`archivedAt`/`archivedBy`) through `moderation.amend`; no schema change. Archived
cases stay searchable (`archived: include|only`) but are hidden from `/cases`,
default search results, and `/mywarnings`. `/case history <user>` shows the
newest 20 cases as a timeline.

`/mywarnings` is user-facing and ephemeral. It reads only the caller's own
active warnings; there is no user option.

All `/case` subcommands and `/cases` require `mod.case`. `/appeal`,
`/mywarnings`, and the appeal-open/modal components are user-facing and have no
permit.

## Restriction roles

`restrictions.ts` implements deny-by-default restriction roles for five types:
`attachments`, `embeds`, `emoji`, `voice`, and `threads`. A type maps to a set
of up to five role ids in the moderation config (`restrictionRoles`), and the
module never creates or edits roles.

- `/restrict <user> <type> [duration] [reason]` (`mod.restrict`, bot needs
  Manage Roles) applies every configured role for the type and creates a case
  with action `restrict_<type>`, `durationMs`, `expiresAt`, and the invoking
  channel plus an optional `message_id` as the case link.
  `restrictionDefaultMinutes` (default 1440) supplies the duration when the
  option is omitted.
- Re-applying extends from the later of now and the current expiry, closes the
  previous case as `Replaced by a restriction extension`, and records a fresh
  case, mirroring `recordTimeoutCase`.
- `/unrestrict <user> <type> [reason]` removes the roles that no other active
  restriction still needs, closes the case, and clears the stored record.
- `/restrictions [user]` (`mod.case`) lists active restrictions with their
  expiry, case number, and role mentions, or the configured roles per type when
  no user is given.
- `/restriction-roles <type> [role] [clear]` (`admin.config`, Manage Roles)
  edits the role set for a type.

Validation runs before every mutation. A configured role that is missing,
managed by an integration, has `Administrator` (which bypasses channel denies),
or sits at or above the bot's or the actor's highest role fails with a card
naming the role and the reason. Guild membership, immunity, and hierarchy are
checked by `resolveModerationTarget` first.

State lives in `module_data` under the guild scope with key `restrictions`,
target id = member id, and `RestrictionRecord` entries per type (`caseId`,
`caseNumber`, `expiresAt`, `appliedAt`, `moderatorId`, `reason`, `roleIds`).
The `restriction-expiry` task (`*/5 * * * *`) pages that key, removes expired
roles, closes their cases, and clears the records; missing guilds or members
still clear stored state so the sweep cannot loop.

`@lumi/db.moderation.findActive` only knows the built-in case kinds, so
restriction state is authoritative for active restrictions and the case row is
the audit trail. Case types are registered on load so modlog cards read
"Attachments restricted" / "Attachments restriction lifted".
