# Logging

Module: `logs` (`modules/logging/logs`). Per-category, audit-log-attributed
event logging rendered as Components V2 cards.

## Configuration

Configuration lives under the `logs` key (`LoggingConfigKey`). A category only
posts when its channel is set; every event toggle defaults to on, so enabling a
channel is the only required step.

### Channels

| Key | Category |
| :--- | :--- |
| `membersLogChannel` | joins, leaves, nicknames, member roles, timeouts, profiles |
| `messageLogChannel` | message create, edit, delete, and bulk delete |
| `editLogChannel` | optional override for message edits |
| `deleteLogChannel` | optional override for message deletes and bulk deletes |
| `rolesLogChannel` | role create, delete, update |
| `channelsLogChannel` | channel create, delete, update; threads |
| `voiceLogChannel` | voice join, leave, move, mute, deafen, stream, camera |
| `serverLogChannel` | server name, icon, owner, verification level |
| `moderationLogChannel` | bans and unbans |

`editLogChannel` and `deleteLogChannel` keep their original meaning: they are
per-event overrides, falling back to `messageLogChannel` when unset.
`ignoredChannels` excludes channels from message events only.

### Event toggles

`logMemberJoins`, `logMemberLeaves`, `logMemberNicknames`, `logMemberRoles`,
`logMemberTimeouts`, `logMemberProfiles`, `logMessageCreates`,
`logMessageEdits`, `logMessageDeletes`, `logMessageBulkDeletes`,
`logRoleChanges`, `logChannelChanges`, `logThreadChanges`, `logVoiceJoins`,
`logVoiceLeaves`, `logVoiceMoves`, `logVoiceStates`, `logServerChanges`,
`logModerationActions`.

## Event coverage

- **Members** — join, leave (with kick attribution when the audit log explains
  it), nickname, role add/remove, timeout applied/extended/removed, username and
  avatar changes (`userUpdate`, one card per mutual guild).
- **Messages** — create, edit (bounded before/after), delete (cached content and
  attachments), bulk delete (one bounded summary, never one card per message).
- **Roles** — create, delete, update of name, color, hoist, mentionable, and
  permissions.
- **Channels** — create, delete, update of name, topic, slowmode, NSFW, parent,
  and permission overwrites. Threads have their own create/delete events.
- **Voice** — join, leave, move, server mute/unmute, server deafen/undeafen,
  stream start/stop, camera on/off. Voice bot accounts are ignored to avoid
  music-bot churn.
- **Server** — name, icon, owner, verification level.
- **Moderation** — ban and unban with audit executor and reason.
- **Not logged** — reactions, emoji, invites, webhooks, stickers, scheduled
  events, presence/status, message pins, and channel overwrite entries on their
  own (they surface through the channel update card).

## Delivery rules

- `resolveEventRoute` checks module enablement, reads the guild config, applies
  the event toggle, and resolves the category channel (with message overrides).
- Every listener is wrapped by `logListener`, so a formatter, cache, or Discord
  failure is logged and never escapes the handler.
- Events are ignored for DMs, for guilds outside this process's shard set, and
  for actions caused by the bot itself unless the action is moderation (bans,
  unbans, kicks, timeouts, server voice mute/deafen).
- `LogRuntime` keeps a bounded in-memory dedupe window (10s by default) so audit
  echoes and repeated gateway events post once. Bulk deletes claim every message
  id so a later individual delete cannot double-post.
- A missing channel, non-sendable channel, or a channel without View Channel or
  Send Messages disables that route for 60s with one warning. Failed sends use
  the same short disable, then retry.
- Cards use one context section (target mention + id, actor, reason) and one
  details section. Empty rows are dropped, reasons are single-lined and clipped,
  message content is fenced at 1024/512 characters, and bulk summaries show at
  most three entries plus a remaining count.
- Audit attribution uses `findAuditEntry`: newest matching entry within 15s for
  the same target. Missing View Audit Log permission degrades to an unknown
  actor instead of failing the event.

## Tests

`modules/logging/logs/tests` covers formatter snapshots per event family,
configuration resolution and fallbacks, deletion/bulk bounds, dedupe, and
route-disable behaviour with plain objects and no Discord client.
