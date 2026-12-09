---
description: "Set up Lumi Tickets: panels and categories, claiming, priorities, inactivity closing, auto-assignment, SLAs, transcripts, feedback, and the dashboard."
---

# Tickets

The Tickets module turns a panel into private support threads. It supports categories, claims,
priorities, notes, canned replies, transcripts, feedback, SLAs, and inactivity automation, with staff
work happening in the thread or on the dashboard.

## Setup and permissions

An administrator creates one or more categories with `/ticket category add`, then posts a panel with
`/ticket setup panel channel:<channel>`. The panel lists every enabled category, and members open a
ticket by choosing one and answering the category's questions.

Setup and category commands (`/ticket setup`, `/ticket category`) require the `tickets.admin` permit,
**Manage Server**, or **Administrator**. Blacklist and canned-reply management (`/ticket blacklist`,
`/ticket tag`) require ticket staff access. Staff actions require a staff role from `staffRoleIds` or
the category's `staff_role` option, or the `tickets.manage` permit. The opener can always close their
own ticket, read its info, and leave feedback.

## Opening and closing tickets

Opening a ticket creates a private thread, adds the opener and staff roles, pings staff when
`mentionStaffOnOpen` is on, and applies `maxOpenPerUser`. Category options can also require roles,
apply a cooldown, cap total open tickets, and set a naming template.

Closing stores the close reason, archives the stored messages, writes an HTML transcript, and uploads
it to `transcriptChannelId` when configured. The thread is archived, and it is also locked unless
`reopenOnUserMessage` is on. A rating prompt follows when feedback is enabled for the category.

## Priority

Priorities are `low`, `normal`, `high`, and `urgent`. They affect ticket list order and SLA deadlines.
New tickets start at the category's `default_priority`, which is `normal` when unset. The opened-ticket
and ticket-info cards expose a priority select, and `/ticket priority` changes the level from inside the
thread.

## Inactivity automation

When `autoCloseEnabled` is on, tickets with no stored activity for `autoCloseMinutes` are closed
automatically. A warning is posted `autoCloseWarningMinutes` before the threshold.

If the last stored message is from ticket staff and the opener has not replied, the ticket is treated
as waiting on the opener. That suppresses both the warning and the auto-close, so staff do not close a
ticket they are waiting on.

With `reopenOnUserMessage`, a reply from the opener on a closed ticket reopens it, unlocks and
unarchives the thread, and starts a new SLA cycle. Staff replies do not reopen tickets.

## Auto-assignment

Set `autoAssignEnabled` and `autoAssignRoleId` to claim each new ticket for a member of that role.
`autoAssignMode:round-robin` rotates through eligible staff; `autoAssignMode:least-open` picks the
member with the fewest open claimed tickets.

The assignee must hold the role and be able to act as ticket staff. Assignment adds the member to the
private thread and records the claim on the ticket.

## SLAs

Enable `slaEnabled` and set `slaStaffChannelId` to receive breach alerts. `slaTargets` maps each
priority to `firstResponseMinutes` and `resolutionMinutes`; `0` disables a target.

```json
{
  "urgent": { "firstResponseMinutes": 15, "resolutionMinutes": 120 },
  "high": { "firstResponseMinutes": 60, "resolutionMinutes": 480 },
  "normal": { "firstResponseMinutes": 240, "resolutionMinutes": 1440 },
  "low": { "firstResponseMinutes": 480, "resolutionMinutes": 2880 }
}
```

A five-minute sweep posts at most one alert per ticket and breach type. Changing a ticket's priority
recalculates its deadlines without re-sending an alert that was already posted, so escalating a
priority cannot spam the staff channel twice.

## Tickets dashboard

The dashboard Tickets page lists tickets with status, category, priority, and unassigned filters, and
the ticket detail page shows recent archived messages, staff notes, SLA state, and claim state. Staff
can claim, assign, unassign, close, and reopen a ticket from the dashboard.

The dashboard resolves staff access with the same rules as Discord: a staff role, `tickets.manage`, or
`tickets.admin`. All actions go through the module's RPC routes, so the dashboard holds no bot token
and cannot write ticket rows directly.

## Tickets configuration

| Key                       | Default        | Meaning                                                                                 |
| :------------------------ | :------------- | :-------------------------------------------------------------------------------------- |
| `transcriptChannelId`     | None           | HTML transcript upload channel                                                          |
| `retentionDays`           | 0              | Delete closed ticket records and stored transcripts after this many days (0 keeps them) |
| `staffRoleIds`            | `[]`           | Additional ticket staff roles                                                           |
| `autoCloseEnabled`        | true           | Enable inactivity closing                                                               |
| `autoCloseMinutes`        | 1440           | Inactivity window                                                                       |
| `autoCloseWarningMinutes` | 60             | Warning lead time                                                                       |
| `reopenOnUserMessage`     | false          | Reopen on an opener reply                                                               |
| `slaEnabled`              | false          | Enable SLA tracking                                                                     |
| `slaStaffChannelId`       | None           | SLA alert channel                                                                       |
| `slaTargets`              | Defaults above | Per-priority first-response and resolution targets                                      |
| `autoAssignEnabled`       | false          | Enable auto-assignment                                                                  |
| `autoAssignRoleId`        | None           | Assignment role                                                                         |
| `autoAssignMode`          | round-robin    | `round-robin` or `least-open`                                                           |
| `feedbackEnabled`         | true           | Post-close rating prompt                                                                |
| `maxOpenPerUser`          | 3              | Simultaneous open tickets per member                                                    |
| `mentionStaffOnOpen`      | true           | Ping staff roles on open                                                                |
| `autoTagEnabled`          | true           | Regex auto-reply tags                                                                   |

Category options override several guild defaults, including staff roles, ping roles, required roles,
feedback, claiming, question set, default priority, and ticket limits.
