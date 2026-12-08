# Server Stats

Module: `modules/community/stats/` (`stats`, config key `stats`).
Guild-only. It owns
message, voice, member, status, and boost statistics and renders Statbot-style
PNG cards with Lumi branding through `canvas`.

## Commands

One top-level command group, `/stats`, with subcommands:

| Subcommand                 | Shows                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `/stats server`            | Server overview: messages, voice, contributors, top members/channels, message + voice chart |
| `/stats members`           | Member counts, joins, leaves, top message/voice members, member chart                       |
| `/stats channels`          | Message and voice activity with channel averages and top channels                           |
| `/stats status`            | Online, idle, DnD, and offline series plus current server totals                            |
| `/stats messages`          | Message lookback, range boxes, top message users/channels, message chart                    |
| `/stats voice`             | Voice lookback, range boxes, top voice users/channels, voice chart                          |
| `/stats user [target]`     | Message/voice ranks, 1d/7d/30d/60d totals, top channels, combined chart                     |
| `/stats top [type] [page]` | Paged leaderboards: message users, voice users, message channels, voice channels            |

Do not add separate `/server`, `/messages`, `/chart`, or `/top` commands.

Every statistic command accepts `lookback` (`1d`, `7d`, `30d`, `60d`; default
`7d`). The hard maximum lookback is 60 days.

Every rendered card has button rows for:

- Refresh
- Chart / Overview toggle
- `1d` / `7d` / `30d` / `60d` lookback selection
- Top leaderboards also get category buttons and Prev/Next pagination

Only the invoking user can operate a card. Cards are Components V2 only; no
embeds. If PNG generation fails, the same data is rendered as a text card with
the same buttons.

## Tracking

- Messages: one increment per non-bot `messageCreate`, coalesced in an
  in-memory delta buffer keyed by guild, channel, user, and hour. The buffer is
  flushed every 5 seconds (and on shard disconnect, module unload, and when it
  fills) as one `INSERT … ON CONFLICT DO UPDATE` per ≤500 rows.
- Voice: active voice sessions are held in memory. A scheduler task
  (`stats:voice-flush`, every 5 minutes) writes the elapsed minute slice to the
  same delta buffer and resets the session start to "now", so a restart loses
  at most one flush interval. Sessions are closed on leave, move, member leave,
  module unload, and when the module is disabled for the guild (time after the
  last enabled check is not counted).
- Joins/leaves: `StatsEvent` rows with `join` / `leave`.
- Boosts: `StatsEvent` rows with `boost` / `unboost` when `premiumSince`
  changes; `/stats members` renders the boosted/unboosted totals.
- Statuses: presence counts (`online`, `idle`, `dnd`, `offline`) plus member,
  voice, channel, role, and boost counts are snapshotted every 10 minutes.
- Ignored channels and members with ignored roles are excluded. Bots are always
  excluded.
- No emoji, activity, or stat-channel tracking exists.

Flush behaviour: a failed batch is merged back into the buffer and retried on
the next tick, so a database outage neither loses counters nor double counts a
partially applied chunk. The buffer is capped, and overflow drops the oldest
deltas with a warning rather than growing without bound.

## Rendering

Each subcommand loads only what it renders: `status` reads snapshots,
`top` reads one family plus totals, `user` reads only that user, and the
remaining views read totals plus the families they display. Per-window
averages and joined/left/boost totals are single SQL aggregates over the four
lookback windows instead of shipping raw rows to the process.

## Snapshots and retention

- Scheduler task `stats:snapshot` runs every 10 minutes and upserts one
  `StatsSnapshot` per enabled guild at the bucket start.
- Scheduler task `stats:retention` runs daily and deletes rows older than the
  90-day hard cap from every Stats table.
- No daily rollups are retained. Longer-range series are aggregated on query
  from raw/hourly buckets; charts are sampled to a fixed point count before
  rendering.

## Database tables

| Table                   | Prisma model         | Purpose                                              |
| ----------------------- | -------------------- | ---------------------------------------------------- |
| `stats_snapshots`       | `StatsSnapshot`      | 10-minute member/status/channel/role/boost snapshots |
| `stats_message_buckets` | `StatsMessageBucket` | Hourly per-guild/channel/user message counts         |
| `stats_voice_buckets`   | `StatsVoiceBucket`   | Per-minute per-guild/channel/user voice seconds      |
| `stats_events`          | `StatsEvent`         | Join, leave, boost, and unboost events               |

Indexes cover guild + time, guild + user + time, and guild + channel + time.

## Permissions and configuration

Config key `stats`:

- `public` (default `true`) — everyone may use `/stats`.
- `ignoredChannels` — channels excluded from tracking.
- `ignoredRoles` — members with any listed role excluded from tracking.

When `public` is off, `/stats` and its buttons require the `stats.view` permit.
The node is registered in the permit catalog (as `stats.view` plus `stats.*`),
so it can be assigned directly in the panel.

## Tests

Unit tests live in `modules/community/stats/tests/` and cover duration parsing,
bucket flooring, minute splitting, range aggregation, averages, sampling,
retention cutoff, top ordering, ranks, formatting, counter coalescing, the
voice-session flush/disable clamp, and leaderboard pagination. They do not
touch Discord or the database.
