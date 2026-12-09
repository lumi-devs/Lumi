---
description: "Configure Lumi Automod: heat thresholds, filter rules, per-rule actions, exemptions, dry-run previews, and hard limits for terms and regex."
---

# Automod

Automod screens every message and adds heat to its author. Heat decays over time, crossing a
threshold escalates to a warning, timeout, or quarantine, filters for terms, regex, invites, links,
mentions, caps, zalgo, duplicates, and near-duplicates add heat and can delete the message, and the
module starts disabled until an administrator enables it.

## How heat is calculated

Each message starts from `perMessage` plus `perMention` for every user and role mention. `@everyone`
and `@here` count as one mention. Filters then add heat: `perFilterHit` for each match from a rule
whose `punish` flag is on, `perLink` for blocked links, `perZalgo` for heavy combining marks,
`perEmoji` for custom and Unicode emoji (up to ten), and `perAttachment` per attachment.

Duplicate heat is added when the previous message is identical. Similar-message heat is added when the
similarity score reaches `similarityThreshold`. Heat decays by `decayPerMinute` and is stored per member
with a 24-hour TTL.

## Escalation order

The filter timeout is considered first: when `filterTimeoutMinutes` is above zero and at least one
matched rule still punishes, the member is timed out and a case is recorded. Otherwise the highest
heat threshold that applies wins, in the order quarantine, timeout, then warning.

A warning is sent only when the member crosses `warnThreshold` on this message, so the channel does not
get a warning for every later message above the threshold. A timeout or quarantine clears the member's
stored heat. Timeouts and quarantines are recorded as moderation cases with `metadata.automatic` set
to `true`.

## Automod rule actions

Rules are the configurable units of the detector. Each rule has five flags.

| Flag      | Effect                                           |
| :-------- | :----------------------------------------------- |
| `enabled` | Rule participates in matching at all             |
| `alert`   | Post a member-facing warning card in the channel |
| `log`     | Write the filter card to the security log        |
| `delete`  | Delete the message                               |
| `punish`  | Rule heat and the filter timeout may fire        |

Defaults are `enabled`, `log`, `delete`, and `punish` on, and `alert` off. Turning `punish` off keeps
the rule's delete, log, and alert actions but stops it from contributing filter heat or triggering
`filterTimeoutMinutes`. The rules are `term`, `regex`, `invite`, `link`, `mentions`, `caps`, `zalgo`,
`duplicate`, and `similar`.

## Automod commands

Every `/automod` subcommand requires the `admin.config` permit.

| Command                                                                     | Effect                                          |
| :-------------------------------------------------------------------------- | :---------------------------------------------- |
| `/automod status [user]`                                                    | Heat, thresholds, filter counts, and exemptions |
| `/automod rules`                                                            | Every rule with its current limits and flags    |
| `/automod toggle rule:<rule> field:<enabled\|alert\|log\|delete\|punish>`   | Flip one flag                                   |
| `/automod term action:<add\|remove> term:<text>`                            | Edit the term list                              |
| `/automod regex action:<add\|remove> pattern:<text>`                        | Edit the regex list                             |
| `/automod exempt action:<add\|remove> kind:<role\|channel\|member> id:<id>` | Edit exemptions                                 |
| `/automod reset scope:<user\|guild> [user]`                                 | Clear stored heat                               |
| `/automod preview message:<text> [user] [channel]`                          | Explain a dry run                               |

`/automod rules` prints each rule's limits followed by its active flags (`alert · log · delete ·
punish`), or `Disabled` when the rule is off.

## Dry-run previews

`/automod preview` reports which rules match, the message heat, the member's stored heat, the resulting
total, and every action that would fire. It never deletes a message, times out a member, or records a
case.

When you pass `user`, the preview also checks trusted roles, configured exemptions, the shop
exemption, and the `automod.bypass` permit, and reports that the member would be skipped. Passing
`channel` lets the preview apply channel exemptions.

## Automod exemptions

`exemptRoleIds`, `exemptChannelIds`, and `exemptUserIds` skip automod for the matching member or
channel. They sit alongside trusted roles (`security.trustedRoleIds`), the `automod.bypass` permit,
and the shop exemption. Trusted roles are checked first.

A member exemption wins over channel and role settings, and a channel exemption skips every message
posted there. Exemptions apply before filters run, so an exempt message adds no heat and produces no
log entry.

## Automod limits

- Terms: at most 100, at most 100 characters each. Duplicates are rejected case-insensitively.
- Regex: at most 50 patterns of at most 200 characters. Patterns must pass the ReDoS-safe compiler,
  which rejects backreferences, lookbehind, nested repetition, and adjacent unbounded repetition.
- Exemptions: at most 50 IDs per kind.

`/automod reset scope:guild` walks the guild's heat index, so it clears every member that accrued heat
and also clears the mention-flood window.

## Automod heat and escalation settings

The settings card fills unset fields from the manifest defaults. A guild with no saved configuration
uses the runtime defaults in the table. The two differ for a few heat keys: `perMention` shows 3,
`perDuplicate` shows 5, `warnThreshold` shows 15, and `timeoutThreshold` shows 30 in the settings
card.

| Key                                                 | Default   | Meaning                                  |
| :-------------------------------------------------- | :-------- | :--------------------------------------- |
| `perMessage`                                        | 0         | Heat per message                         |
| `perMention`                                        | 0         | Heat per user or role mention            |
| `perDuplicate`                                      | 0         | Heat for an exact repeat                 |
| `perSimilar`                                        | 0         | Heat for a near-duplicate                |
| `similarityThreshold`                               | 0.85      | Near-duplicate cut-off                   |
| `perZalgo`                                          | 0         | Heat for zalgo text                      |
| `perFilterHit`                                      | 10        | Heat per punishing rule match            |
| `perAttachment`                                     | 0         | Heat per attachment                      |
| `perEmoji`                                          | 0         | Heat per emoji                           |
| `perLink`                                           | 0         | Heat per blocked link                    |
| `decayPerMinute`                                    | 10        | Heat lost per minute                     |
| `warnThreshold`                                     | 0         | Warning heat (0 disables)                |
| `timeoutThreshold`                                  | 0         | Timeout heat (0 disables)                |
| `quarantineThreshold`                               | 0         | Quarantine heat (0 disables)             |
| `timeoutMinutes`                                    | 10        | Heat timeout duration                    |
| `filterTimeoutMinutes`                              | 0         | Filter-hit timeout (0 disables)          |
| `multiplierEnabled` / `multiplierBase`              | false / 2 | Multiply heat while panic mode is active |
| `lockdownMentionThreshold`                          | 0         | Mention flood that engages lockdown      |
| `lockdownWindowSeconds` / `lockdownDurationMinutes` | 30 / 10   | Flood window and lockdown length         |

## Automod filter and exemption settings

The filter and exemption keys define what the filters match and who skips screening. Filter and
escalation cards go to the guild security log channel (`security.logChannelId`).

| Key                                                    | Default      | Meaning        |
| :----------------------------------------------------- | :----------- | :------------- |
| `terms` / `regexRules`                                 | `[]`         | Filter lists   |
| `blockInvites` / `inviteAllowlist`                     | false / `[]` | Invite filter  |
| `blockLinks` / `linkAllowlist`                         | false / `[]` | Link filter    |
| `maxMentions` / `maxCapsPercent` / `capsMinLength`     | 0 / 0 / 12   | Content limits |
| `rules`                                                | `{}`         | Per-rule flags |
| `exemptRoleIds` / `exemptChannelIds` / `exemptUserIds` | `[]`         | Exemptions     |
