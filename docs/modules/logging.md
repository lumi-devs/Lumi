---
description: "Configure Lumi Logging: per-category channels for members, messages, roles, channels, voice, server, and moderation events, with ignored channels."
---

# Logging

The Logging module posts audit events to per-category channels for members, messages, roles, channels,
voice, server changes, and moderation. Each category has a destination channel and per-event toggles,
and the dashboard edits the same settings as `/lumi`.

## Event categories

Each category has its own destination channel. A category is silent until you set a channel, so the
module never guesses a log destination.

| Category             | Events                                         | Channel key            |
| :------------------- | :--------------------------------------------- | :--------------------- |
| Members              | Join, leave, nickname, roles, timeout, profile | `membersLogChannel`    |
| Messages             | New message, edit, delete, bulk delete         | `messageLogChannel`    |
| Roles                | Role create, delete, update                    | `rolesLogChannel`      |
| Channels and threads | Create, delete, update                         | `channelsLogChannel`   |
| Voice                | Join, leave, move, state change                | `voiceLogChannel`      |
| Server               | Name, icon, owner, verification changes        | `serverLogChannel`     |
| Moderation           | Ban and unban                                  | `moderationLogChannel` |

`editLogChannel` overrides `messageLogChannel` for edits, and `deleteLogChannel` overrides it for
single and bulk deletes. Leaving either override empty sends those events to the message channel.

## Logging toggles

Each event has a boolean toggle, and all toggles default to on. Bans and unbans share
`logModerationActions`. Setting a toggle to false stops that event even when its channel is configured.
The toggles are grouped the same way as the dashboard form: members, messages, roles and channels,
voice, server, and moderation.

Turning off a category channel is not the same as turning off its toggles. A missing channel means
there is nowhere to post, while a false toggle means the event is discarded before routing.

## Message filters

`ignoredChannels` excludes channels and threads from message logging. The filter applies to message
creates, edits, deletes, and bulk deletes only; member, role, channel, voice, server, and moderation
events ignore it.

The filter lets a server keep a busy bot channel or a private staff channel out of the audit log without
disabling message logging everywhere.

## Logging permissions

The bot needs **View Channel** and **Send Messages** in each destination channel. If either is
missing, the module logs one warning and disables that route for 60 seconds instead of retrying every
event. The route is retried after the cooldown, so fixing the channel permissions restores logging
without a restart.

Actor attribution for role, channel, member, and moderation changes uses the Discord audit log. The
bot needs **View Audit Log** for names to appear; without it, events still post with an unknown actor.
A failed audit-log lookup is cached for 60 seconds to avoid rate limits.

## Duplicates and ordering

Gateway events can arrive twice, and some changes also produce an audit-log echo. The module keeps a
process-local dedupe window of 10 seconds (2048 entries) keyed by event, guild, and target, so the
same change posts once.

Dedupe and route state are per process. In a sharded deployment each replica logs the guilds its shards
own, which is the same set it receives events for.

## Logging dashboard

The dashboard Logging page edits the same channel and toggle settings as `/lumi`. It offers text and
announcement channels as destinations, and the bot still needs View Channel and Send Messages in the
chosen channel.

Saving the form sends the full configuration through the bot's RPC route, which validates it against
the module schema before writing. A schema error leaves the stored configuration unchanged.

## Logging configuration

All keys are optional. Channel keys default to `None`, and every `log*` toggle defaults to `true`.

| Key group                     | Keys                                                                                                                                                                                   |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Channels                      | `membersLogChannel`, `messageLogChannel`, `editLogChannel`, `deleteLogChannel`, `rolesLogChannel`, `channelsLogChannel`, `voiceLogChannel`, `serverLogChannel`, `moderationLogChannel` |
| Member toggles                | `logMemberJoins`, `logMemberLeaves`, `logMemberNicknames`, `logMemberRoles`, `logMemberTimeouts`, `logMemberProfiles`                                                                  |
| Message toggles               | `logMessageCreates`, `logMessageEdits`, `logMessageDeletes`, `logMessageBulkDeletes`                                                                                                   |
| Role and channel toggles      | `logRoleChanges`, `logChannelChanges`, `logThreadChanges`                                                                                                                              |
| Voice toggles                 | `logVoiceJoins`, `logVoiceLeaves`, `logVoiceMoves`, `logVoiceStates`                                                                                                                   |
| Server and moderation toggles | `logServerChanges`, `logModerationActions`                                                                                                                                             |
| Filter                        | `ignoredChannels`                                                                                                                                                                      |

The module has no slash commands. Configure it from `/lumi` → Modules → Logging or from the dashboard
Logging page.
