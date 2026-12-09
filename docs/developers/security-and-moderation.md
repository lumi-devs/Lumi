# Security and moderation hardening

Lumi's security modules and moderation commands share one set of guards, so a role hierarchy check or a lock behaves the same wherever it runs. This page lists the shared primitives, then the module-specific behaviour that depends on them, including the cases where a degraded dependency is reported instead of hidden.

## Shared hardening utilities

**Regex compilation.** User-supplied patterns, such as automod rules and filter lists, go through `compileSafeRegex`, `safeRegexTest`, `invalidRegexPatterns`, and `RegexMaxLength` in `packages/module-kit/src/regex.ts`. The compiler enforces `RegexMaxLength = 200`, rejects backreferences, nested unbounded quantifiers, adjacent unbounded repetitions on overlapping atoms, and more than two sequential unbounded wildcard repetitions, and caches up to 256 compiled entries. Modules still ignore unsafe stored patterns at read time, because another writer can bypass the dashboard's check.

**Locks and cooldowns.** `withKeyLock(services, key, fn, { deadlineMs, lockTtlMs, pollMs })` takes the distributed lock and throws if the deadline expires. `withTryKeyLock` makes one attempt and returns `{ acquired, result? }`, `tryKeyLock` returns a manual release function or `null`, and `claimCooldown` claims a key with `setNx`.

**Role hierarchy.** `@lumi/module-kit` exports `canManageMember`, `canManageRole`, `resolveManageableRole`, and `findMissingPermissions`; `modules/shared/roles.ts` adds the guild wrappers. `canManageRole` rejects `@everyone`, integration-managed roles, a missing bot member, a missing Manage Roles permission, and a role at or above the bot's highest role. `canBotManageGuildRole`, `canActorManageGuildRole`, and `canManageGuildRole` add the actor hierarchy and guild-owner exemption before any role grant or removal.

## Security module behaviour

- **Anti-nuke.** Per-action sliding windows plus one aggregate window cover every destructive action type. Trusted-role revocation (`revoke-trust`), `log`, `quarantine`, and `ban` responses come from `modules/shared/security.ts`. Window counters require Redis; when the store fails, the error propagates and the module registers an unhealthy `antinuke-counter-store` health check, so detection pauses visibly instead of silently counting in one process.
- **Panic mode.** One guild state record plus module locks. The command gate refuses mutating commands for everyone except the guild owner and bot owners until the timer expires. It exposes the `security.lockdown` capability so anti-nuke and automod can engage it.
- **Automod.** Custom regex rules use the shared compiler, message handling reads settings once per message, and bypass decisions are cached for 60 seconds. Trusted roles, channel exemptions, and `automod.bypass` are evaluated together.
- **Join gate and verification.** Join actions can log, kick, time out, or quarantine. Verification validates tokens in `verification/token.ts`, supports an inline typed challenge with three attempts, delivers the prompt by DM with a fallback channel or the guild system channel, and never kicks a member whose prompt could not be delivered; that member keeps the pending role.
- **Backups and auto recovery.** `security/backups` snapshots channels, roles, and settings through `modules/shared/backup-store/`, with validation, diffing, store limits, and restore ordering. `security/autorecovery` depends on `backups` and can restore the latest snapshot after panic mode or a nuke detection.
- **Shared security settings.** `modules/shared/security-config.ts` defines one schema for the log channel, quarantine role, trusted roles, and related keys, and every security module reads it through `getSecurityConfig`.

## Moderation behaviour

- **Cases.** Every punishment is a case with a number, target, moderator, reason, optional expiry, and modlog card. `/case view` and `/case edit` are the read and reason-amend surfaces, with bounded pagination and filtering.
- **Atomic state changes.** Quarantine and warn transitions use lock-guarded reads and writes. `/warn remove` closes an active warning, and warn escalation is an exhaustive switch over the configured actions, so an unhandled action does nothing instead of guessing.
- **Action and case ordering.** The Discord mutation runs first. The case insert is retried once; a persistent failure reports "action succeeded, case not recorded" rather than claiming the punishment failed.
- **Voice mute and timeout expiry.** Persistent voice mutes survive restarts and are swept from stored state. A five-minute task closes timeout cases whose `expiresAt` has passed.
- **Channel locks.** `/lock` stores the `@everyone` Send Messages allow/deny snapshot in module data; `/unlock` restores it exactly, and `/unlockdown` restores every recorded channel.
- **Restriction roles.** `/restrict` and `/unrestrict` assign a role per restriction type: attachments, embeds, emoji, voice, and threads. `/restriction-roles` binds the roles, durations default from module config, and a sweep removes expired restrictions.
- **Appeals.** Ban, kick, timeout, quarantine, voice mute, and softban cases can be appealed. An appeal opens a private thread in the configured channel, enforces a per-user cooldown, and records a status. Staff can uphold, reduce, or revoke; reducing a punishment records a new case.
- **Audit reconciliation.** When enabled, a 15-minute task compares recent cases with Discord audit-log entries and reports three kinds of drift: an action with no case, a case with no action, and an executor mismatch.
- **Hierarchy checks.** Ban, kick, softban, timeout, channel, purge, note, quarantine, and restriction commands check target, actor, and bot hierarchy before any Discord call.

## Failure handling

A guard that cannot evaluate its rules denies access: permits fail closed, and the security health checks make a missing distributed counter store visible. Lock contention returns a user-facing "Already Running" card for commands. Every command failure is logged with the guild ID, module, and error, and the error store keeps a bounded trace, which owners can read with `/owner errors_list`.
