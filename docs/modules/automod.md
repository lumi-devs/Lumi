# Automod

Heat-based message screening. Every message adds heat to the author; heat
decays over time and crossing a threshold escalates to a warning, timeout, or
quarantine. Filters (terms, regex, invites, links, mentions, caps, zalgo,
duplicates, and near-duplicates) add heat and can delete the message.

## Escalation

| Setting | Meaning |
| :--- | :--- |
| `warnThreshold` | Heat at which the member is warned in the channel |
| `timeoutThreshold` | Heat at which the member is timed out for `timeoutMinutes` |
| `quarantineThreshold` | Heat at which the member is quarantined |
| `decayPerMinute` | Heat lost per minute |
| `multiplierEnabled` / `multiplierBase` | Multiply heat while panic mode is active |
| `filterTimeoutMinutes` | Timeout applied on a filter hit after the message is deleted |

Order: the filter timeout runs first, then quarantine, then timeout, then warn.
A timed-out member's heat is cleared; a warning is only sent when the member
crosses the threshold, not on every message above it. Timeouts and quarantines
are recorded as moderation cases with `metadata.automatic = true`.

## Rules

Rules are the configurable units of the detector. Each one has five flags:

| Flag | Effect |
| :--- | :--- |
| `enabled` | Rule participates in matching at all |
| `alert` | Post a member-facing warning card in the channel |
| `log` | Write the filter card to the security log |
| `delete` | Delete the message |
| `punish` | Rule heat and the filter timeout may fire |

Defaults are `enabled`, `log`, `delete`, and `punish` on, `alert` off, which is
the behaviour every server had before per-rule flags existed. Turning `punish`
off on a rule keeps its `delete`, `log`, and `alert` actions but stops it from
contributing filter heat or triggering `filterTimeoutMinutes`.

Rules: `term`, `regex`, `invite`, `link`, `mentions`, `caps`, `zalgo`,
`duplicate`, `similar`. `/automod rules` prints each rule's limits followed by
its active flags (`alert · log · delete · punish`), or `Disabled`.

## Commands

All `/automod` subcommands require the `admin.config` permit.

| Command | Effect |
| :--- | :--- |
| `/automod status [user]` | Heat, thresholds, filter counts, and exemptions |
| `/automod rules` | Every rule with its current limits and flags |
| `/automod toggle rule:<rule> field:<enabled\|alert\|log\|delete\|punish>` | Flip one flag |
| `/automod term action:<add\|remove> term:<text>` | Edit the term list |
| `/automod regex action:<add\|remove> pattern:<text>` | Edit the regex list |
| `/automod exempt action:<add\|remove> kind:<role\|channel\|member> id:<id>` | Edit exemptions |
| `/automod reset scope:<user\|guild> [user]` | Clear stored heat |
| `/automod preview message:<text> [user] [channel]` | Explain a dry run |

`/automod preview` reports which rules match, the message heat, the member's
stored heat, the resulting total, and every action that would fire. It never
deletes, times out, or records a case. With `user`, it also checks trusted
roles, exemptions, and the `automod.bypass` permit, and reports that the member
would be skipped.

## Exemptions and limits

- `exemptRoleIds`, `exemptChannelIds`, and `exemptUserIds` skip automod for the
  matching member or channel. They sit alongside trusted roles
  (`security.trustedRoleIds`), the `automod.bypass` permit, and the shop
  exemption; trusted roles win first.
- Terms: at most 100, at most 100 characters each, duplicates rejected
  case-insensitively.
- Regex: at most 50 patterns of at most 200 characters. Patterns must pass the
  ReDoS-safe compiler; backreferences, lookbehind, nested repetition, and
  adjacent unbounded repetitions are rejected.
- Exemptions: at most 50 IDs per kind.

`/automod reset scope:guild` walks the guild's heat index, so it clears every
member that accrued heat and also clears the mention-flood window.

## Configuration

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `perMessage` | 0 | Heat per message |
| `perMention` | 0 | Heat per user/role mention |
| `perDuplicate` | 0 | Heat for an exact repeat |
| `perSimilar` | 0 | Heat for a near-duplicate |
| `similarityThreshold` | 0.85 | Near-duplicate cut-off |
| `perZalgo` | 0 | Heat for zalgo text |
| `perFilterHit` | 10 | Heat per punishing rule match |
| `perAttachment` | 0 | Heat per attachment |
| `perEmoji` | 0 | Heat per emoji |
| `perLink` | 0 | Heat per blocked link |
| `decayPerMinute` | 10 | Heat decay |
| `warnThreshold` | 0 | Warning heat (0 disables) |
| `timeoutThreshold` | 0 | Timeout heat (0 disables) |
| `quarantineThreshold` | 0 | Quarantine heat (0 disables) |
| `timeoutMinutes` | 10 | Heat timeout duration |
| `filterTimeoutMinutes` | 0 | Filter-hit timeout (0 disables) |
| `terms` / `regexRules` | `[]` | Filter lists |
| `blockInvites` / `inviteAllowlist` | off / `[]` | Invite filter |
| `blockLinks` / `linkAllowlist` | off / `[]` | Link filter |
| `maxMentions` / `maxCapsPercent` / `capsMinLength` | 0 / 0 / 12 | Content limits |
| `rules` | `{}` | Per-rule flags |
| `exemptRoleIds` / `exemptChannelIds` / `exemptUserIds` | `[]` | Exemptions |
| `lockdownMentionThreshold` | 0 | Mention flood that engages lockdown |

Filter and escalation cards go to the guild security log channel
(`security.logChannelId`). The module's `logChannelId` field is legacy and is
not read by the current listener.
