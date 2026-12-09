# Tickets

The tickets module provides private ticket threads with categories, claims,
priorities, notes, canned replies, transcripts, feedback, SLAs, and inactivity
automation.

## Opening and closing

Administrators create categories with `/ticket category add` and post a panel
with `/ticket setup panel`. Members choose a category, answer the configured
questions, and receive a private thread. Staff can claim a ticket, change its
priority from the card or `/ticket priority`, add notes, and close it. Closing
locks and archives the thread, writes a transcript, and optionally asks the
opener for a rating.

## Priority

Priorities are `low`, `normal`, `high`, and `urgent`. They affect the ticket
list order and the SLA deadlines. The opened-ticket and ticket-info cards expose
a priority select, and `/ticket priority` remains available.

## Inactivity automation

When `autoCloseEnabled` is on, tickets with no activity for `autoCloseMinutes`
are closed automatically. A warning is posted `autoCloseWarningMinutes` before
the threshold. If the newest archived message is from ticket staff, the ticket is
treated as waiting on the opener and is skipped.

With `reopenOnUserMessage`, a reply from the opener on a closed ticket reopens it,
unlocks and unarchives the thread, and starts a new SLA cycle. Staff replies do
not reopen tickets.

## Auto-assignment

Set `autoAssignEnabled` and `autoAssignRoleId` to claim each new ticket for a
member of that role. `autoAssignMode:round-robin` rotates through the role;
`autoAssignMode:least-open` picks the member with the fewest open claimed
tickets. The assignee is added to the private thread.

## SLAs

Enable `slaEnabled` and set `slaStaffChannelId` to receive breach alerts.
`slaTargets` maps each priority to `firstResponseMinutes` and
`resolutionMinutes`; `0` disables a target. A five-minute task posts at most one
alert per ticket and breach type. Changing a ticket's priority recalculates its
deadlines without re-sending an alert that was already posted.

```json
{
  "urgent": { "firstResponseMinutes": 15, "resolutionMinutes": 120 },
  "high": { "firstResponseMinutes": 60, "resolutionMinutes": 480 },
  "normal": { "firstResponseMinutes": 240, "resolutionMinutes": 1440 },
  "low": { "firstResponseMinutes": 480, "resolutionMinutes": 2880 }
}
```

## Configuration

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `transcriptChannelId` | null | HTML transcript upload channel |
| `retentionDays` | 0 | Delete closed tickets after this many days |
| `staffRoleIds` | `[]` | Additional ticket staff roles |
| `autoCloseEnabled` | true | Enable inactivity closing |
| `autoCloseMinutes` | 1440 | Inactivity window |
| `autoCloseWarningMinutes` | 60 | Warning lead time |
| `reopenOnUserMessage` | false | Reopen on an opener reply |
| `slaEnabled` | false | Enable SLA tracking |
| `slaStaffChannelId` | null | SLA alert channel |
| `slaTargets` | defaults | Per-priority targets |
| `autoAssignEnabled` | false | Enable auto-assignment |
| `autoAssignRoleId` | null | Assignment role |
| `autoAssignMode` | round-robin | `round-robin` or `least-open` |
| `feedbackEnabled` | true | Post-close rating prompt |
| `maxOpenPerUser` | 3 | Simultaneous open tickets per member |
| `mentionStaffOnOpen` | true | Ping staff roles on open |
| `autoTagEnabled` | true | Regex auto-reply tags |
