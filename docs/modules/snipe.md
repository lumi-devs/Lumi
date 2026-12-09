---
description: "Show recently deleted and edited Discord messages with Lumi Snipe, including access rules, in-memory cache limits, and audit logging."
---

# Snipe

The Snipe module shows recent deleted and edited messages in a channel, including attachments and
bot-authored messages. It lives at `modules/utility/snipe`, answers `/snipe` and `/editsnipe`, and keeps
its cache in process memory rather than PostgreSQL.

## Snipe commands

| Command                        | Purpose                                                        |
| :----------------------------- | :------------------------------------------------------------- |
| `/snipe [channel] [index]`     | Newest deleted message in the channel, or the entry at `index` |
| `/editsnipe [channel] [index]` | Previous and current content of a recently edited message      |

Both commands reply ephemerally and work only inside a server. `channel` defaults to the channel where
the command was used. `index` is 1-based: `1` is the most recent entry, `2` the one before it, and so
on.

With a prefix, `.snipe 2` reads the second newest entry because a bare number cannot be a channel, and
`.snipe #general 2` targets another channel.

## Snipe access

Access always requires **Manage Messages** in the target channel. When `allowModeratorsOnly` is
`false`, the `utility.snipe` permit can grant access instead, which suits staff roles that should not
receive Manage Messages. Cached content is never shown before this check passes.

The access check runs against the target channel, not the channel where the command was typed. A
member who can manage one channel cannot use that permission to read another channel's cache.

## Snipe cache

The cache is process memory only, so a restart clears it and another replica does not see entries
cached by this process. Discord delivers each guild's events to its owning shard, so every replica
caches the events it is responsible for.

- Deletes and edits have separate buffers per channel.
- Each buffer keeps at most 10 entries per channel; `maxPerChannel` can lower that.
- Entries expire after 15 minutes; `maxAgeMinutes` can lower that.
- At most 500 channels are tracked. The least recently used channel is evicted at the limit.
- The same message is stored once: a repeated delete replaces the existing entry, and a second edit
  replaces the previous edit snapshot.
- Message content is clipped before storage and rendered inside a code fence sized to the longest
  backtick run, so content cannot escape the formatting.
- Attachments are rendered as links. The first image attachment becomes the card thumbnail;
  non-image attachments stay links.

## Ignored messages

- Direct messages are ignored; both commands refuse to run outside a server.
- Events for a guild outside this process's shard are ignored.
- Messages the bot cannot read (missing **View Channel** or **Read Message History**) are not cached.
- Messages without a known author are skipped.
- Bot-authored messages are cached and marked as bot messages.
- Messages with no text content are cached and rendered with a "no text content" note.

## Snipe audit logging

When `logChannelId` is set, each successful reveal posts a warning card naming the actor, channel,
message, and author. The card is written after the ephemeral reply, so a missing or unreadable log
channel logs a warning and does not block the reveal.

## Snipe configuration

Configuration lives under the `snipe` key in guild settings. Enablement is owned by `GuildModule`
only, and the schema has no `enabled` field.

| Key                   | Default | Meaning                                                                  |
| :-------------------- | :------ | :----------------------------------------------------------------------- |
| `maxAgeMinutes`       | 15      | How long entries remain available (1–15)                                 |
| `maxPerChannel`       | 10      | Recent deletes and edits kept per channel (1–10)                         |
| `allowModeratorsOnly` | true    | Require Manage Messages; when off, `utility.snipe` may also grant access |
| `logChannelId`        | None    | Optional text channel that records each view of cached content           |

An unreadable or invalid stored configuration disables the feature for that guild and logs a warning.
The module does not fall back to defaults silently.
