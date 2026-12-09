# Security

Modules: `antinuke`, `join-gate`, `verification`, `panic`, `backups`,
`autorecovery`, `automod`. Shared helpers live in
`modules/shared/security.ts` and `modules/shared/security-config.ts`.

## Automatic punishments become cases

When a security response actually applies a punishment, it also records a
moderation case through `services.modlog.createCase`, so the action appears in
the case list and the guild's modlog channel:

- `applyResponse` (anti-nuke, automod) records `ban` and `quarantine` cases.
- `applyJoinAction` (join gate) records `kick`, `timeout`, and `quarantine`
  cases.
- Automod's filter timeout and heat timeout record `timeout` cases with the
  configured duration and an `expiresAt`.

All automatic cases set `metadata.automatic = true`, carry a clear reason
(`Anti-nuke: …`, `Join gate: …`, `Automod filter: …`, `Automod heat …`), and use
the bot user as the moderator. `recordAutomaticCase` is best effort: a case
write failure is logged and never reverses an applied punishment.

Because automatic timeouts store `expiresAt`, the moderation module's timeout
sweep closes them through `services.modlog.closeCase` and posts the closure
card like any other timeout case.

## Automod rule surface

`modules/security/automod` keeps one heat engine and one config document
(`AutomodConfigSchema`, stored under the `automod` key). The rule surface is
configuration and UX on top of it, not a second detector:

- `config.ts` owns the schema, the bounds, and `readAutomodConfig` /
  `saveAutomodConfig`. Every write goes through `saveAutomodConfig`, which
  re-parses the whole document before `services.moduleConfig.save`.
- `rules.ts` owns the rule catalogue (`term`, `regex`, `invite`, `link`,
  `mentions`, `caps`, `zalgo`, `duplicate`, `similar`), the per-rule flags
  (`enabled`, `alert`, `log`, `delete`, `punish`), and the pure config
  mutations used by the command. Defaults (`enabled`, `log`, `delete`,
  `punish` on; `alert` off) reproduce the pre-rule behaviour exactly.
- `detect.ts` owns classification: `applyFilters` returns matches, heat,
  `deleteMessage`, `alert`, `log`, `punish`, and the legacy reason strings.
  `selectFilterTimeout` / `selectHeatPunishment` pick the one punishment that
  fires, in the engine's original order. `dryRunAutomod` reuses both for
  `/automod preview` and mutates nothing.
- `heat.ts` owns decayed heat, the per-guild heat index set, and reset.
  `message.ts` owns the listener; `punish.ts` executes one punishment and is
  the only place automod records an automatic case.

Rule semantics:

- `enabled` off removes the rule from matching, reasons, and heat.
- `delete` deletes the message when any matched rule allows it.
- `log` writes the filter card to the security log; the escalation card for a
  punishment is always posted.
- `alert` posts a member-facing warning card in the channel.
- `punish` lets the rule contribute filter heat and trigger
  `filterTimeoutMinutes`; a match from rules with `punish` off still deletes,
  logs, and alerts according to its own flags.

Bounds: 100 terms of at most 100 characters, 50 regex rules of at most
`RegexMaxLength` (200) characters that must pass `compileSafeRegex`, and 50
exemptions per kind. Duplicate terms are rejected case-insensitively.

Exemptions live in the same config document (`exemptRoleIds`,
`exemptChannelIds`, `exemptUserIds`) and are checked after trusted roles but
before the shop exemption and the `automod.bypass` permit. Guild-wide resets
walk the `lumi:security:automod:heat-index:<guildId>` set, so they only clear
members that actually accrued heat.

`/automod` is gated by `admin.config` and exposes `status`, `rules`, `toggle`,
`term`, `regex`, `exempt`, `reset`, and `preview`.

## Stored regex safety

Automod `regexRules` and join-gate `filterUsernamePatterns` are untrusted.
Stored patterns are compiled with `compileSafeRegex` and matched with
`safeRegexTest`; invalid patterns are skipped for that evaluation and warned once
by `warnInvalidRegexPatterns`. Never compile stored patterns with `new RegExp`.

## Backups: plan, drill, then restore

`modules/security/backups/` owns the restore pipeline. Snapshots and storage
live in `modules/shared/backup-store/` (`snapshotGuild`, `createBackup`,
`toBackupRecord`); restore logic does not. There is exactly one restore entry
point, `runRestore` in `index.ts`: acquire `restore-lock`, store a pre-restore
snapshot, re-plan against the live guild, execute. Commands, buttons, and the
RPC routes only render its outcome.

- `plan.ts` is pure. `buildRestorePlan({ guildId, backup, current, prune,
protectedChannelIds })` compares two snapshots and returns the ordered
  operation list (roles → categories → channels → overwrites → positions →
  prune) plus counts and warnings. Keep the diff logic here; do not compare
  live Discord objects directly.
- `drill.ts` (`runRestoreDrill`) is read-only and consumes the same plan, so a
  drill can never disagree with a restore. It validates the format version,
  parent and overwrite references, bot permissions, and role hierarchy.
- `executor.ts` applies the plan in batches of four with a pause and retries a
  rate-limited call once. `50001`/`50013` stop the run; `10003`/`10011`/`10013`/
  `50035` skip the resource and continue. Overwrites are written as one atomic
  set per channel.

Restores are additive: resources match by stored ID, then by a unique name
(roles) or name and type (channels), so applying the same backup twice creates
nothing. An ambiguous name match is reported and left untouched rather than
duplicated. Deletion only happens when the caller passes `prune`; the plan keeps
the invoking channel and never deletes Discord-managed roles or `@everyone`.

Backups are format `version: 1`. The loader reads the raw row so an unsupported
version is rejected with its own card instead of looking like a missing backup.
Guild settings and module configuration are not captured; do not add restore
operations for them without extending the snapshot format first.

`modules/shared/backup-store/restore.ts` still provides `restoreBackup` for auto
recovery. Do not add new callers; the backups module uses the plan pipeline.
