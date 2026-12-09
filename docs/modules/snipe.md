# Snipe

Module: `snipe` (`modules/utility/snipe`). Shows recently deleted and edited
messages in a channel.

## Commands

| Command | Purpose |
| :--- | :--- |
| `/snipe [channel] [index]` | Newest deleted message in the channel, or the entry at `index` |
| `/editsnipe [channel] [index]` | Previous and current content of a recently edited message |

Both commands are ephemeral and server-only. `channel` defaults to the channel
where the command was used. `index` is 1-based: `1` is the most recent entry,
`2` the one before it, and so on.

Access always requires **Manage Messages** in the target channel. When
`allowModeratorsOnly` is `false`, the `utility.snipe` permit can grant access
instead, for staff roles that should not receive Manage Messages. Cached content
is never shown before this check passes.

## Configuration

Configuration lives under the `snipe` key in the guild settings.

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `maxAgeMinutes` | `15` | How long entries remain available. 1–15. |
| `maxPerChannel` | `10` | Number of recent deletes and edits kept per channel. 1–10. |
| `allowModeratorsOnly` | `true` | Require Manage Messages; when off, `utility.snipe` may also grant access. |
| `logChannelId` | `null` | Optional text channel that records each time cached content is viewed. |

Enablement is owned by `GuildModule` only. The schema has no `enabled` field.

An unreadable or invalid stored configuration disables the feature for that
guild and logs a warning. There is no silent fallback to defaults.

## Cache

The cache is process memory only; nothing is written to PostgreSQL.

- Deletes and edits have separate buffers per channel.
- At most 10 entries per buffer per channel (`maxPerChannel` can lower this).
- Entries expire after 15 minutes (`maxAgeMinutes` can lower this).
- At most 500 channels are tracked. The least recently used channel is evicted
  when the limit is reached.
- The same message is stored once: repeated deletes replace the existing entry,
  and a second edit replaces the previous edit snapshot.
- Message content is clipped before storage, and rendered inside a code fence
  sized to the longest backtick run so content cannot escape formatting.
- Attachments are rendered as links. The first image attachment is also used as
  the card thumbnail. Non-image attachments are links only.

Because the cache is in memory, a restart clears it and another replica does not
see the entries cached by this process. Discord only delivers each guild's
events to its owning shard, so every replica caches the events it is responsible
for.

## Ignored messages

- Direct messages are ignored; both commands refuse to run outside a server.
- Events for a guild outside this process's shard are ignored.
- Messages the bot cannot read (missing **View Channel** or **Read Message
  History**) are not cached, and messages without a known author are skipped.
- Bot-authored messages are cached and clearly marked as bot messages.
- Messages with no text content are cached and rendered with a "no text content"
  note.

## Audit logging

When `logChannelId` is set, every successful reveal posts a warning card naming
the actor, channel, message, and author. A missing or unreadable log channel logs
a warning and does not block the ephemeral reply.
