# Utility

Utility modules live under `modules/utility/`. Current modules: `afk`, `info`,
`nick`, `reminders`, `snipe`, and `tempvc`.

| Module      | Surface                                                                                |
| ----------- | -------------------------------------------------------------------------------------- |
| `afk`       | `/afk [reason]`; nickname prefix and mention replies while AFK                         |
| `info`      | `/avatar`, `/banner`, `/whois`, `/serverinfo`, and `/info user\|channel\|role\|emoji`  |
| `nick`      | `/nick` with role-hierarchy checks; optional self-service                              |
| `reminders` | `/remind` create/list/cancel/clear/snooze; see [reminders.md](../domains/reminders.md) |
| `snipe`     | `/snipe` and `/editsnipe`; see below                                                   |
| `tempvc`    | Join-to-create voice channels; see [tempvc.md](../domains/tempvc.md)                   |

## AFK

The `afk` module stores AFK state in `module_data` and marks the member AFK on
`/afk`. With `nickPrefixEnabled`, it prefixes the nickname with `nickPrefix`
(default `[AFK] `) and restores the previous nickname when the member speaks or
runs `/afk` again. With `mentionReply` on, mentions reply with the reason and
timestamp; `maxReasonLength` (default 200, max 500) bounds the reason.

## Info commands

The `info` module ships `/avatar`, `/banner`, `/whois`, `/serverinfo`, and a
consolidated `/info` group with `user`, `channel`, `role`, and `emoji`
subcommands. It has no config fields.

## Nicknames

`/nick` changes a member's nickname after role-hierarchy checks. With
`allowSelfNick` on, a member holding the `mod.nick` permit may change their own
nickname. `maxLength` (default 32) caps the result.

## Snipe

Module: `snipe` (`modules/utility/snipe`). `/snipe` and `/editsnipe` reveal
recently deleted or edited messages in a channel.

- Cache: process memory only, separate delete/edit buffers per channel, 10
  entries per buffer, 15-minute TTL, 500 channels with LRU eviction. The same
  message ID replaces its previous entry.
- Bounds: `maxAgeMinutes` (1–15) and `maxPerChannel` (1–10) can only lower the
  hard limits.
- Access: **Manage Messages** in the target channel is always required. With
  `allowModeratorsOnly: false`, the `utility.snipe` permit can substitute for
  staff roles that do not hold Manage Messages. Content is checked only after
  this gate passes.
- Ignored: DMs, guilds outside this process's shard, messages the bot cannot
  read, and entries without a known author. Bot messages are cached and marked;
  empty messages render a no-content note.
- Config: `maxAgeMinutes`, `maxPerChannel`, `allowModeratorsOnly`,
  `logChannelId`. Invalid or unreadable stored config disables the feature for
  that guild and logs a warning instead of falling back to defaults.
- `logChannelId` receives an audit card each time cached content is revealed.
- Storage is not durable and has no GDPR surface beyond process memory; no
  PostgreSQL rows or Redis keys are written.

## Tests

`modules/utility/snipe/tests/` covers ring-buffer eviction, TTL expiry, index
selection, edit replacement, channel LRU eviction, config parsing and failure,
card rendering, and command permission denial.

```sh
nix develop --command bunx vitest run modules/utility/snipe
```
