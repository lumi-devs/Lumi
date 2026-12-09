---
description: "Run Lumi's case-backed moderation: bans, kicks, timeouts, warnings, appeals, restriction roles, case search, and audit-log reconciliation."
---

# Moderation

The Moderation module records every punishment as a numbered case with a target, moderator, reason,
optional expiry, and a modlog card. It covers bans, kicks, timeouts, warnings, notes, purge, channel
locks and lockdown, softban, quarantine, voice mute, appeals, case search, and restriction roles.

## Moderation commands and permits

Each command checks a permit (`requiredPermit`) before it runs, and the dispatcher also reports a missing bot permission
before Discord rejects the call. Access is controlled via `requiredPermit` and `/permits` rather than Discord's
built-in `defaultMemberPermissions` on slash commands.

| Command                        | Permit                 | Bot permission   |
| :----------------------------- | :--------------------- | :--------------- |
| `/ban`, `/unban`               | `mod.ban`, `mod.unban` | Ban Members      |
| `/softban`                     | `mod.ban`              | Ban Members      |
| `/kick`                        | `mod.kick`             | Kick Members     |
| `/timeout`                     | `mod.timeout`          | Moderate Members |
| `/warn`                        | `mod.warn`             | None             |
| `/note`                        | `mod.note`             | None             |
| `/purge`                       | `mod.purge`            | Manage Messages  |
| `/lock`, `/unlock`             | `mod.lock`             | Manage Channels  |
| `/lockdown`                    | `mod.lockdown`         | Manage Channels  |
| `/quarantine`, `/unquarantine` | `mod.quarantine`       | Manage Roles     |
| `/vcmute`, `/unvcmute`         | `mod.vcmute`           | Mute Members     |
| `/restrict`, `/unrestrict`     | `mod.restrict`         | Manage Roles     |
| `/restrictions`                | `mod.case`             | None             |
| `/restriction-roles`           | `admin.config`         | Manage Roles     |
| `/case`, `/cases`              | `mod.case`             | None             |
| `/appeal`, `/mywarnings`       | None                   | None             |

Role hierarchy and immunity are checked before a member-targeted punishment, so the bot cannot punish a
member above it and cannot touch a role listed in `immuneRoleIds`. `maxTargets` caps how many members
one `/ban` or `/kick` call handles.

`/timeout` accepts durations such as `30s`, `10m`, `2h`, `7d`, or `1h30m`; a bare number means
minutes. Prefix users can run the same command as `.mute`.

## Moderation cases

Cases are created through the shared case helper, which retries once, remembers the reason for
autocomplete, and journals reconcilable cases. Closing a case flips its `active` state and posts a
closure card.

A renewed timeout closes the previous case first. The `timeout-expiry` task runs every five minutes
and closes timeout cases whose `expiresAt` has passed, so an expired timeout does not stay open in the
case list. `/case view` shows the target, moderator, reason, linked message or channel, archive state,
and whether the case is active or closed.

## Restriction roles

Restriction roles deny one capability each and are handed out for a duration. The types are
`attachments` (Attach Files), `embeds` (Embed Links), `emoji` (reactions and external emoji), `voice`
(Speak), and `threads` (creating public and private threads). The module does not create roles; you
create each role in Discord with the matching deny.

`/restriction-roles type:<type> role:<role>` adds a role to a type. `clear:true` removes every role
for that type, and running the command without options lists the current setup. A type accepts up to
five roles. Roles that are missing, managed by an integration, carry `Administrator`, or sit at or
above the bot's or the actor's highest role are rejected with a card that names the role.

## Applying restrictions

`/restrict user:<user> type:<type> [duration] [reason]` applies every role for the type, records a
`restrict_<type>` case, and stores an expiry. The duration is in minutes and defaults to
`restrictionDefaultMinutes`, which is 1440 (one day). The optional `message_id` links the offending
message to the case.

Re-applying an active restriction extends from the later of now and the current expiry and replaces
the case, so a member never holds two parallel restriction cases. `/unrestrict` removes the roles,
closes the case, and clears the record. A role still required by another active restriction stays in
place.

`/restrictions user:<user>` lists active restrictions with their expiry, case number, and roles, and
flags roles that were deleted from the server. Without a user it prints the configured roles per type.
The `restriction-expiry` task runs every five minutes, removes expired roles, and closes their cases.

## Moderation appeals

`/appeal` opens a private thread in `appealChannelId` for one of the member's own active punishments:
ban, kick, timeout, quarantine, voice mute, or softban. Staff uphold, reduce, or revoke the punishment
from the thread card. Reducing records a warning, revoking reverses the punishment where Discord
allows it, and both decisions close the case.

Only one appeal can be open per case, and `appealCooldownHours` limits repeat appeals. If no appeals
channel is configured, the command explains what an administrator must set instead of failing
silently.

## Case search and history

`/case search <user>` filters by moderator, type, active state, date range, and archive state, then
pages through the results. `/case archive` and `/case unarchive` write `metadata.archived`. Archived
cases stay searchable with `archived:include` or `archived:only`. `/case history <user>` shows the
newest 20 cases, and `/cases <user>` provides a paginated list. `/mywarnings` is user-facing and shows
only the caller's active warnings.

The dashboard lists cases guild-wide through the module's repository methods, which accept target,
moderator, type, active, archive, and date filters with case-number keyset paging (limit at most 100).
The read-only repository methods do not change case rules: Discord commands still create, close, and
archive cases through the module.

## Audit-log reconciliation

With `reconcileEnabled` on, the `audit-reconcile` task runs every 15 minutes. It compares the last
`reconcileWindowMinutes` of Discord audit-log entries with recent cases and reports actions without a
case, cases without an action, and executor mismatches to the guild security log.

Reconciliation never mutates cases. Each run also stores a bounded report in `module_data` under
`reconcile-report` (latest 20 entries), which the dashboard Reconciliation page renders.

## Moderation dashboard

When the module is enabled, the guild sidebar shows Cases, Appeals, Restrictions, and Reconciliation.
All reads and writes go through the module's RPC routes, and the dashboard holds no bot token.

| Page           | What it shows                                                | Actions                |
| :------------- | :----------------------------------------------------------- | :--------------------- |
| Cases          | Filtered, paginated case list with active and archived state | None                   |
| Case #N        | Metadata, linked channel and message, appeal state           | Archive, unarchive     |
| Appeals        | Open and decided appeals                                     | Uphold, reduce, revoke |
| Restrictions   | Active restriction roles and configured roles per type       | None                   |
| Reconciliation | Latest audit-log drift report                                | None                   |

Reads need the `mod.case` or `mod.manage` permit, or an admin permit. Appeal decisions need
`mod.manage` or an admin permit. Case lookups are guild-scoped, so a case number from another server
returns `404`. Archive toggles are idempotent, and an appeal decision returns the stored outcome when
the appeal was already decided, so a double click cannot reverse a punishment twice.

## Moderation configuration

| Key                         | Default | Meaning                                                       |
| :-------------------------- | :------ | :------------------------------------------------------------ |
| `quarantineRoleId`          | None    | Role assigned by `/quarantine`; quarantine fails without it   |
| `maxTargets`                | 10      | Targets per ban or kick command (1–100)                       |
| `immuneRoleIds`             | `[]`    | Roles whose members cannot be moderated                       |
| `warnThresholds`            | `{}`    | Active-warning count to action; timeout entries store seconds |
| `appealsEnabled`            | true    | Allow appeal threads                                          |
| `appealChannelId`           | None    | Text channel that holds appeal threads                        |
| `appealCooldownHours`       | 24      | Hours between appeals (0 disables)                            |
| `reconcileEnabled`          | false   | Run audit-log reconciliation                                  |
| `reconcileWindowMinutes`    | 60      | Audit-log window per run (5–1440)                             |
| `restrictionRoles`          | `{}`    | Role IDs per restriction type, up to five each                |
| `restrictionDefaultMinutes` | 1440    | Default `/restrict` duration                                  |

Restriction state is stored in `module_data` under the guild scope with the key `restrictions`, as one
row per member and one record per type. The case row is the audit trail; the stored record is what
keeps an active restriction, its expiry, and its case ID across restarts.
