# Moderation

Case-backed moderation. Every punishment is a case with a number, target,
moderator, reason, optional expiry, and a modlog card. Bans, kicks, timeouts,
warnings, notes, purge, channel lock and lockdown, softban, quarantine, voice
mute, appeals, case search, and restriction roles all live in this module.

## Commands

| Command | Permit | Bot permission |
| :--- | :--- | :--- |
| `/ban`, `/unban`, `/softban` | `mod.ban`, `mod.unban` | Ban Members |
| `/kick` | `mod.kick` | Kick Members |
| `/timeout` | `mod.timeout` | Moderate Members |
| `/warn` | `mod.warn` | Moderate Members |
| `/note` | `mod.note` | — |
| `/purge` | `mod.purge` | Manage Messages |
| `/lock`, `/unlock`, `/lockdown` | `mod.lock`, `mod.lockdown` | Manage Channels |
| `/quarantine`, `/unquarantine` | `mod.quarantine` | Manage Roles |
| `/vcmute`, `/unvcmute` | `mod.vcmute` | Mute Members |
| `/restrict`, `/unrestrict` | `mod.restrict` | Manage Roles |
| `/restrictions` | `mod.case` | — |
| `/restriction-roles` | `admin.config` | Manage Roles |
| `/case …`, `/cases` | `mod.case` | — |
| `/appeal`, `/mywarnings` | none | — |

Each command also declares the Discord default member permission it mirrors, so
the dispatcher can report a missing bot or user permission as a card before
Discord rejects the call. Hierarchy and immunity are checked before every
mutation (`resolveModerationTarget`).

## Cases

All cases are created through `services.modlog.createCase` via the shared
`recordCase` helper, which retries once, remembers the reason for autocomplete,
and journals reconcilable cases. Closures go through
`services.modlog.closeCase`, which flips `active` and posts the closure card.
A renewed timeout closes the previous case first; the `timeout-expiry` task
(`*/5 * * * *`) closes cases whose `expiresAt` passed.

## Restriction roles

Restriction roles deny one capability each and are handed out for a duration.
The types are `attachments`, `embeds`, `emoji`, `voice`, and `threads`. Each
type maps to up to five role ids in `restrictionRoles`; the role must deny the
matching capability (Attach Files, Embed Links, reactions and external emoji,
Speak, creating threads) — configure that deny in Discord. The module never
creates roles.

`/restriction-roles type:<type> role:<role>` adds a role, `clear:true` removes
every role for a type, and running it without options lists the current setup.
Roles that are missing, managed by an integration, have `Administrator`, or sit
at or above the bot's or the actor's highest role are rejected with a card
naming the role.

`/restrict user:<user> type:<type> [duration] [reason]` applies every role for
the type, records a `restrict_<type>` case, and stores an expiry. Duration is in
minutes and defaults to `restrictionDefaultMinutes` (1440 = one day). The
optional `message_id` links the offending message to the case.
Re-applying an active restriction extends from the later of now and the current
expiry and replaces the case, so a member never ends up with two parallel
restriction cases. `/unrestrict` removes the roles, closes the case, and clears
the record; roles still needed by another active restriction stay in place.

`/restrictions user:<user>` lists active restrictions with expiry (Discord
relative timestamps), case number, and roles, flagging roles that were deleted
from the server. Without a user it prints the configured roles per type.

The `restriction-expiry` task (`*/5 * * * *`) sweeps stored restrictions, removes
expired roles, closes their cases, and leaves members it can no longer see
untouched beyond clearing their state.

## Appeals

`/appeal` opens a private thread for one of the member's own active punishments
(ban, kick, timeout, quarantine, voice mute, softban). Staff uphold, reduce, or
revoke from the thread card; reducing records a warning, revoking reverses the
punishment where Discord allows it, and both close the case. One open appeal per
case; `appealCooldownHours` limits repeat appeals.

## Case search, archive, and history

`/case search <user>` filters by moderator, type, active state, date range, and
archive state, and pages through results. `/case archive` and `/case unarchive`
write `metadata.archived`; archived cases stay searchable with
`archived:include|only`. `/case history <user>` shows the newest 20 cases.
`/mywarnings` is user-facing and shows only the caller's active warnings.

The dashboard also lists cases guild-wide through
`moderation.listForGuild` / `countForGuild`, which take target, moderator, type,
active, archive, and date filters with `caseNumber` keyset paging (limit ≤ 100).
These read-only repository methods do not bypass any case rule: Discord commands
still create, close, and archive cases through the module.

## Audit-log reconciliation

With `reconcileEnabled`, the `audit-reconcile` task (`*/15 * * * *`) compares the
last `reconcileWindowMinutes` of audit-log entries with recent cases and reports
actions without a case, cases without an action, and executor mismatches to the
security log channel. It never mutates cases. Each run also persists a bounded
report in `module_data` (`reconcile-report`, latest 20 items) that the dashboard
`/audit` page renders.

## Dashboard

When the module is enabled, the guild sidebar shows Cases, Appeals,
Restrictions, and Reconciliation. All reads and writes go through the module's
RPC routes; the dashboard holds no bot token.

| Page | What it shows | Actions |
| :--- | :--- | :--- |
| `Cases` | Filtered, paginated case list with active/archived state | — |
| `Case #N` | Metadata, linked channel/message, appeal state | Archive, unarchive |
| `Appeals` | Open or decided appeals | Uphold, reduce, revoke |
| `Restrictions` | Active restriction roles and configured roles per type | — |
| `Reconciliation` | Latest audit-log drift report | — |

Reads need the `mod.case` or `mod.manage` permit (or an admin permit); appeal
decisions need `mod.manage` or admin. Case lookups are guild-scoped, so a case
number from another server returns `404`. Archive toggles are idempotent, and an
appeal decision returns the stored outcome when the appeal was already decided,
so a double click cannot reverse a punishment twice.

## Configuration

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `quarantineRoleId` | null | Quarantine role |
| `maxTargets` | 10 | Targets per ban/kick command |
| `immuneRoleIds` | `[]` | Roles that cannot be moderated |
| `warnThresholds` | `{}` | Active-warning count → timeout/kick/ban/quarantine |
| `appealsEnabled` | true | Allow appeal threads |
| `appealChannelId` | null | Appeals channel |
| `appealCooldownHours` | 24 | Hours between appeals (0 disables) |
| `reconcileEnabled` | false | Run audit reconciliation |
| `reconcileWindowMinutes` | 60 | Reconciliation window |
| `restrictionRoles` | `{}` | Role ids per restriction type |
| `restrictionDefaultMinutes` | 1440 | Default `/restrict` duration |

Restriction state is stored in `module_data` under the guild scope with key
`restrictions` (one row per member, one record per type). The case row is the
audit trail; the stored record is what makes an active restriction, its expiry,
and its case id survive restarts.
