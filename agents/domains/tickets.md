# Tickets

Module: `modules/community/tickets/` (`tickets`, config key
`tickets`). The module is
toggleable per guild; when disabled its commands, listeners, and auto-close
sweep stop for that guild.

Tickets are **private threads only**. The module never creates a ticket text
channel. A panel posted in a normal text or announcement channel is the parent
for every private thread it opens.

## Files

| File                | Purpose                                                       |
| ------------------- | ------------------------------------------------------------- |
| `manifest.json`     | Module metadata and `/lumi` config controls                   |
| `index.ts`          | Module definition, command/listener registration, sweep timer |
| `commands/`         | `/ticket` command group, split by subcommand                  |
| `routing.ts`        | One customId layout, emitters, parser, and route-key union    |
| `interactions.ts`   | Panel buttons/selects, menu/text open flow, feedback buttons  |
| `sessions.ts`       | Short-lived open-session state shared through cache           |
| `policy.ts`         | Opening policy checks and category claiming/feedback rules    |
| `autotags.ts`       | Regex auto-tag matching and automatic replies                 |
| `panel.ts`          | Components V2 panel, opened-ticket, and info cards            |
| `config.ts`         | Zod config and question/id parsing                            |
| `access.ts`         | Manager, permit, and category staff-role checks               |
| `repository.ts`     | Prisma reads and message archive helpers                      |
| `ticket-service.ts` | Close/transcript/feedback, inactivity warning/close, reopen   |
| `sla.ts`            | Per-ticket SLA deadlines, breach detection, and alert dedupe  |
| `assignment.ts`     | Round-robin or least-open auto-assignment                      |
| `priority.ts`       | Priority persistence, SLA refresh, and list sort order        |
| `transcript.ts`     | HTML file write and transcript-channel upload                 |
| `html.ts`           | Escaping and HTML transcript renderer                         |
| `naming.ts`         | Thread naming template and sanitization                       |
| `validation.ts`     | Close and feedback validation                                 |
| `inactivity.ts`     | Pure warning/close/awaiting-user decision                     |
| `listeners.ts`      | `messageCreate` archiving/reopen and orphaned cleanup         |

## Flow

1. An admin runs `/ticket category add` to create at least one enabled category.
   Categories hold staff/ping/required roles, up to five text or menu questions,
   an opening message, cooldown and open-ticket limits, claiming/feedback
   toggles, a thread naming template, and a default priority.
2. `/ticket setup panel` posts a Components V2 card in a text/announcement
   channel. The card has a category string select and an **Open Ticket** button;
   `TicketPanel` stores the channel, message ID, title, description, and category
   IDs.
3. Selecting a category (or pressing Open Ticket for the panel's first category)
   checks module state, blacklist, required roles, per-user/category limits, and
   cooldown. Text-only categories open a modal; categories with menu questions
   start a short-lived session and show one select per menu question (optional
   questions get a Skip button), followed by a modal for any text questions.
4. When the flow completes the module re-checks policy and verifies the bot
   holds **Create Private Threads** and **Manage Threads** in the panel channel;
   without both it replies with a "Missing Thread Permissions" card and creates
   nothing. It then creates a private thread, adds the opener, adds the members
   of the category and config staff roles (capped at 25 so private threads are
   actually visible to staff without `Manage Threads`), creates a `Ticket`,
   archives an initial question/answer summary, and posts an opened-ticket card
   with the category opening message that pings the category ping roles. The
   opener receives an ephemeral link to the thread.
5. Every message in an open ticket thread is archived to `TicketMessage` with
   HTML-escaped content and attachment metadata. Non-bot messages refresh
   `Ticket.lastActivityAt`; the first non-opener message records
   `firstResponseAt`/`firstResponseBy`. Messages matching an auto-tag regex
   receive a single canned reply per tag per ticket.
6. Staff claim/unclaim, set priority, add notes, add/remove members, send tags,
   and manage tags/blacklist from inside the thread. Claiming respects the
   category toggle and records `claimedAt`. Claim and release use conditional
   `updateMany` writes: non-admin claim only succeeds while `claimedBy` is null,
   admin claim only replaces a different claimant, and release only clears the
   caller's own claim (admins can clear any). A zero-row update reports that the
   claim changed instead of overwriting the winner. The opener or staff can
   close. `/ticket close` without `reason:` first replies with a danger
   confirmation card (Cancel is the left/default button; the confirm button
   re-checks access and the open state); supplying `reason:` still closes
   immediately.
7. Closing first claims the open→closed transition with a conditional
   `updateMany({ where: { id, status: "open" } })`. A lost race (second staff
   click, another replica, the auto-close sweep) returns `count: 0` and stops
   before any transcript, upload, or feedback prompt, so those side effects
   happen exactly once. The winner fetches any messages missing from the
   archive, streams an escaped HTML transcript to disk (capped at 5 MiB with a
   truncation banner), uploads it to the configured transcript channel, stores
   the message URL in `Ticket.transcriptUrl` (or `null` when the upload failed
   or no channel is configured; a local filesystem path is never stored), sends
   a 1-5 feedback prompt when enabled globally and for the category, then locks
   and archives the thread.
8. Feedback can be submitted once by the opener through the prompt buttons or
   `/ticket feedback`.

Deleting a ticket thread (or losing its channel to a permission purge) fires a
`threadDelete`/`channelDelete` listener that closes the matching open row with
`closedBy = "system"` and reason "Ticket thread deleted" and no transcript. Staff
can also recover any orphaned row with `/ticket close ticket:<id>`.

A five-minute scheduler task (`auto-close`) warns open tickets
`autoCloseWarningMinutes` before the inactivity threshold, then closes them when
`lastActivityAt` is older than `autoCloseMinutes`. A ticket
whose newest archived message is from ticket staff is treated as awaiting the
opener and is skipped, so staff cannot accidentally close the ball back into the
member's court. Warnings are recorded against the ticket's `lastActivityAt`, so
one warning is posted per inactivity cycle. Closing goes through the normal
close/transcript path and records `closedBy = "system"`. The shared scheduler
holds a distributed lock per tick, so replicas do not double-close.

With `reopenOnUserMessage`, a message from the opener on a closed ticket flips
the row back to `open`, clears the close metadata, unlocks and unarchives the
thread, restarts the SLA cycle, and posts a confirmation card. The transition is
serialized with a per-ticket distributed lock. Staff and bot messages never
reopen a ticket.

`autoAssignEnabled` claims each new ticket for a member of `autoAssignRoleId`.
`autoAssignMode` is `round-robin` (cursor stored in `module_data`) or
`least-open` (counts open claimed tickets). The assignee is added to the private
thread before the opened-ticket card is posted.

## SLA tracking

`slaEnabled` stores one SLA record per ticket under `sla:<ticketId>` in
`module_data`. Each record carries the priority, cycle start, first-response and
resolution deadlines, and one dedupe flag per breach type. Targets come from
`slaTargets[priority]`; a zero target disables that deadline. The five-minute
`sla-sweep` task checks open tickets and posts a single warning card per ticket
and breach type to `slaStaffChannelId`. A failed channel send does not set the
flag, so the next sweep retries it.

SLA records are deleted when a ticket closes or is pruned by retention. A
priority change recomputes the deadlines from the ticket's creation time but
keeps existing breach flags, preventing escalation from spamming staff.

A daily `retention-cleanup` task deletes closed ticket rows (and their local
HTML transcripts) older than the guild's `retentionDays` when it is greater than
zero. Uploaded transcript-channel messages are not deleted.

## Commands

All commands live under `/ticket`.

| Command                                                | Who             | Purpose                                                                     |
| ------------------------------------------------------ | --------------- | --------------------------------------------------------------------------- |
| `/ticket setup panel`                                  | Admin           | Post a ticket panel                                                         |
| `/ticket category add`                                 | Admin           | Create a category                                                           |
| `/ticket category edit`                                | Admin           | Edit roles, policy, opening message, questions, template, priority, enabled |
| `/ticket category remove`                              | Admin           | Delete a category and detach it from panels                                 |
| `/ticket category list`                                | Admin           | List categories and their settings                                          |
| `/ticket close` (`ticket:<id>` is staff-only)          | Opener or staff | Close, transcript, lock/archive; recover orphaned tickets by ID              |
| `/ticket claim` / `unclaim`                            | Staff           | Claim/assign or release a ticket                                            |
| `/ticket priority`                                     | Staff           | Set low/normal/high/urgent (the opened/info cards also expose a select)     |
| `/ticket note`                                         | Staff           | Add an internal note included in the transcript                             |
| `/ticket add` / `remove`                               | Staff           | Add/remove a thread member                                                  |
| `/ticket blacklist add` / `remove` / `list`            | Staff           | Manage members barred from opening                                          |
| `/ticket tag add` / `edit` / `remove` / `list` / `use` | Staff           | Manage canned replies, regex auto-tags, and posting                         |
| `/ticket feedback`                                     | Opener          | Rate a closed ticket once                                                   |
| `/ticket info`                                         | Opener or staff | Show ticket metadata, notes, feedback                                       |
| `/ticket list`                                         | Staff           | List open, closed, or all tickets                                           |

Category questions are supplied as a JSON array:

```json
[
  {
    "label": "What do you need help with?",
    "style": "short",
    "required": true
  },
  {
    "label": "Add any details",
    "style": "long",
    "required": false,
    "maxLength": 1024
  }
]
```

Menu questions use `type: "menu"`, one to 25 `options`, and optional
`minValues`/`maxValues` (default 1):

```json
[
  {
    "type": "menu",
    "label": "Which service?",
    "required": true,
    "options": [
      { "label": "Billing", "description": "Invoices and payments" },
      { "label": "Technical", "description": "Bugs and outages" }
    ]
  },
  { "type": "text", "label": "Anything else?", "style": "long" }
]
```

Thread naming templates support `{user}` (display name), `{username}`,
`{id}`, `{category}`, and `{number}`. Names are sanitized to Discord-safe
characters and capped at 100 characters.

## Permissions

- `tickets.admin` permit, guild owner, Discord **Administrator**, or **Manage
  Server** gates setup, category management, and admin service actions.
- `tickets.manage` permit, category `staffRoleIds`, the config
  `staffRoleIds`, or a manager gates staff actions (claim, priority, notes,
  members, tags, blacklist, list).
- The category's staff roles are additive access on top of permits and global
  staff roles.
- The opener can close their own ticket, view its info, and leave feedback.
- Ticket blacklist checks happen before a modal opens and again before the
  ticket row is created.

## Transcript storage and escaping

- Files are written to `data/transcripts/<guildId>/<ticketId>.html`, streamed
  fragment by fragment and capped at 5 MiB. Messages past the cap are dropped
  and the HTML plus the close card and upload card report the truncation.
- The same HTML is uploaded to `transcriptChannelId` as
  `ticket-<ticketId>.html`; uploaded messages are not removed by retention.
  `Ticket.transcriptUrl` stores that message URL, or `null` when no channel is
  configured or the upload failed — a local filesystem path is never stored or
  shown to users.
- Local transcript files are removed when `retentionDays` prunes a closed
  ticket.
- Message content is stored HTML-escaped in `TicketMessage.content`. The
  renderer escapes ticket metadata, category, subject, note text, author names,
  attachment names/URLs, and message content before writing HTML (archived
  message content is normalized first so it is escaped exactly once).
- The transcript includes ticket ID, guild, category, opener, subject, status,
  priority, claim, timestamps, close reason, staff notes, every archived message,
  and attachment links.

## Config

| Key                   | Type    | Default | Meaning                                      |
| --------------------- | ------- | ------- | -------------------------------------------- |
| `transcriptChannelId` | channel | `null`  | Upload target for HTML transcripts           |
| `retentionDays`       | number  | `0`     | Delete closed tickets/transcripts after days |
| `staffRoleIds`        | role[]  | `[]`    | Extra roles treated as ticket staff          |
| `autoCloseEnabled`    | boolean | `true`  | Enable inactivity closing                    |
| `autoCloseMinutes`    | number  | `1440`  | Inactivity window in minutes                 |
| `autoCloseWarningMinutes` | number | `60` | Warn this long before the inactivity close   |
| `reopenOnUserMessage` | boolean | `false` | Reopen when the opener replies after close   |
| `slaEnabled`          | boolean | `false` | Track first-response and resolution targets  |
| `slaStaffChannelId`   | channel | `null`  | One alert per ticket and SLA breach type     |
| `slaTargets`          | json    | defaults | Per-priority first-response/resolution minutes |
| `autoAssignEnabled`   | boolean | `false` | Claim new tickets for an assignment role     |
| `autoAssignRoleId`    | role    | `null`  | Staff role used for auto-assignment          |
| `autoAssignMode`      | select  | `round-robin` | `round-robin` or `least-open`          |
| `feedbackEnabled`     | boolean | `true`  | Send the post-close feedback prompt          |
| `maxOpenPerUser`      | number  | `3`     | Maximum simultaneous open tickets per member |
| `mentionStaffOnOpen`  | boolean | `true`  | Ping category ping/staff roles on open       |
| `autoTagEnabled`      | boolean | `true`  | Send regex-triggered canned replies          |

## Database tables

- `TicketPanel` — panel channel, message, title, description, category IDs.
- `TicketCategory` — staff/ping/required roles, questions JSON, opening message,
  cooldown/limits, claiming/feedback toggles, naming template, default priority,
  position, enabled.
- `Ticket` — channel/thread ID, opener, status, claim/claim time, first response,
  priority, subject, close metadata, transcript URL, feedback, last activity.
- `TicketMessage` — escaped message archive with attachment metadata.
- `TicketNote` — internal staff notes included in transcripts.
- `TicketBlacklist` — guild/user blacklist with reason and creator.
- `TicketTag` — guild canned replies with optional auto-tag regex.
- `TicketTagApplication` — records which auto-tags were applied to a ticket.

The schema and migration are owned by the database package; the module does not
alter them. SLA deadlines, breach flags, and inactivity warnings live in
`module_data` under `sla:<ticketId>` and `inactivity:warn:<ticketId>`; assignment
rotation uses `assign:cursor`.

## Tests

- `tests/sla.test.ts`: breach detection, notification dedupe, priority refresh.
- `tests/inactivity.test.ts`: warning/close thresholds, awaiting-user skip, reopen.
- `tests/assignment.test.ts`: round-robin rotation and least-open selection.
- `tests/priority.test.ts`: urgency ordering and persisted priority/SLA refresh.
- `tests/routing.test.ts`: the priority select customId round-trips.
