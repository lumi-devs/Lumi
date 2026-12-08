# Security & Moderation Hardening

Lumi v2 applies defense-in-depth guards across shared utilities, security modules, and moderation commands.

---

## 1. Shared Hardening Utilities (`modules/shared/`)

### ReDoS-Safe Regex Compilation (`modules/shared/regex.ts`)

User-supplied regular expressions (e.g., in automod filters) are validated and compiled through `compileSafeRegex`, `safeRegexTest`, and `invalidRegexPatterns`:

- Enforces `RegexMaxLength = 200`.
- Rejects backreferences (`\1`–`\9`, `\k<name>`), nested unbounded quantifiers, adjacent unbounded repetitions on overlapping atoms, and more than 2 sequential unbounded wildcard repetitions.
- Caches compiled `SafeRegexResult` entries up to `RegexCacheLimit = 256`.

### Lock TTLs & Contention (`@lumi/module-kit`)

`withKeyLock(services, key, fn, { deadlineMs, lockTtlMs, pollMs })` waits for a
key, then throws if the deadline expires; `withTryKeyLock(services, key, ttlMs,
fn)` makes a single attempt and returns `{ acquired: boolean, result? }`; and
`tryKeyLock(services, key, ttlMs)` returns a manual release function or `null`.
Each helper takes a process-local lock and, when `services.db.cache`
is distributed, a Redis lock via `takeLock(key, ttlMs)`.

### Role & Hierarchy Guards (`modules/shared/roles.ts`)

- `canManageRole` checks `@everyone`, managed roles, `ManageRoles`, and position comparison.
- `canBotManageGuildRole`, `canActorManageGuildRole`, and `canManageGuildRole` enforce **both** bot hierarchy and actor hierarchy (respecting guild ownership) before any role assignment or removal.

---

## 2. Security Module Hardening (`modules/security/`)

- **Anti-Nuke (`antinuke/`)**: Per-action sliding windows plus one aggregate window across every destructive action type, trusted-role revocation (`revoke-trust`), and `log`/`quarantine`/`ban` responses via `modules/shared/security.ts`. Counter windows fall back to an in-process store and report a health failure when the distributed store is unavailable, so detection never silently no-ops.
- **Panic Mode (`panic/`)**: A real lockdown. It writes one guild state record plus module locks, and the command gate refuses mutating commands for everyone except the guild owner and bot owners until the timer expires. It exposes the `security.lockdown` capability so anti-nuke and automod can engage it, and it never trips on the guild owner's own actions.
- **Automod (`automod/`)**: Uses `compileSafeRegex` / `safeRegexTest` for custom regex rules, a single batched settings read per message, and a 60 s cached bypass decision.
- **Join Gate (`join-gate/`) & Verification (`verification/`)**: Hardened token validation (`verification/token.ts`), join-action enforcement (`log`, `kick`, `timeout`, `quarantine`), and member fetch fallbacks. The inline verification mode is a typed challenge submitted through a modal (three attempts), delivered by DM with a fallback prompt in a configured channel or the guild system channel. A member whose prompt could not be delivered keeps the pending role and is never kicked on timeout.
- **Shared security settings (`modules/shared/security-config.ts`)**: One schema and reader for the guild-wide security settings (log channel, quarantine role, trusted roles) used by every security module.
- **Backups (`backups/` & `modules/shared/backup-store/`)**: Hardened snapshot validation, diffing (`diff.ts`), store limits (`store.ts`), and safe restore ordering (`restore.ts`).

---

## 3. Moderation Module Hardening (`modules/moderation/mod/`)

- **Case Pagination (`commands/case.ts`)**: Hardened pagination bounds and filtering for guild moderation cases. `/case view` and `/case edit` are the read and reason-amend surfaces.
- **Quarantine & Warn Atomicity (`commands/quarantine.ts`, `commands/warn.ts`, `helpers.ts`)**: Atomic lock-guarded state transitions and consistent case creation. `/warn remove` closes an active warning, and warn escalation is an exhaustive `WarnAction` switch whose unmatched branch performs no action.
- **Action/Case Separation (`helpers.ts`, `commands/{ban,kick,timeout,softban,quarantine}.ts`)**: The Discord mutation runs first; the case insert is retried once and a persistent failure reports "action succeeded, case not recorded" instead of reporting the punishment as failed.
- **Persistent Voice Mute Expiry (`commands/voice.ts`, `helpers.ts`)**: Persistent scheduled/stored `vcmute` expiration handling across restarts.
- **Timeout Case Expiry (`commands/timeout.ts`)**: A five-minute task closes timeout cases whose `expiresAt` has passed.
- **Reversible Channel Locks (`commands/channel.ts`)**: `/lock` stores the `@everyone` Send Messages allow/deny snapshot in module data; `/unlock` restores it exactly and `/unlockdown` restores every recorded channel.
- **Hierarchy & Permission Checks (`commands/ban.ts`, `commands/kick.ts`, `commands/softban.ts`, `commands/timeout.ts`, `commands/channel.ts`, `commands/purge.ts`, `commands/note.ts`)**: Enforces target/actor/bot hierarchy and permission checks before applying moderation actions.
