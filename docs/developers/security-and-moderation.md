# Security & Moderation Hardening

Lumi v2 applies defense-in-depth guards across shared utilities, security modules, and moderation commands.

---

## 1. Shared Hardening Utilities (`modules/shared/`)

### ReDoS-Safe Regex Compilation (`modules/shared/regex.ts`)

User-supplied regular expressions (e.g., in automod filters) are validated and compiled through `compileSafeRegex`, `safeRegexTest`, and `invalidRegexPatterns`:

- Enforces `RegexMaxLength = 200`.
- Rejects backreferences (`\1`–`\9`, `\k<name>`), nested unbounded quantifiers, adjacent unbounded repetitions on overlapping atoms, and more than 2 sequential unbounded wildcard repetitions.
- Caches compiled `SafeRegexResult` entries up to `RegexCacheLimit = 256`.

### Lock TTLs & Contention (`modules/shared/lock.ts`)

`tryWithLock(services, key, ttlMs, fn, waitMs?)`:

- Validates that `ttlMs` is a positive finite number (`RangeError` otherwise).
- Tracks local in-process lock expiry (`localLocks`) alongside distributed Redis locks (`services.helpers.cache.takeLock(key, ttlMs)`), returning `{ ok: false, reason: "busy" | "unavailable" }` instead of hanging indefinitely.

### Role & Hierarchy Guards (`modules/shared/roles.ts`)

- `canManageRole` checks `@everyone`, managed roles, `ManageRoles`, and position comparison.
- `canBotManageGuildRole`, `canActorManageGuildRole`, and `canManageGuildRole` enforce **both** bot hierarchy and actor hierarchy (respecting guild ownership) before any role assignment or removal.

---

## 2. Security Module Hardening (`modules/security/`)

- **Anti-Nuke (`antinuke/`) & Betrayal (`betrayal/`)**: Hardened threshold tracking, trusted/staff bypass checks, and atomic response execution (`log`, `quarantine`, `ban`) via `modules/shared/security.ts`.
- **Panic Mode (`panic/`)**: Hardened state transitions and lockouts in `panic/state.ts` and `panic/index.ts`.
- **Automod (`automod/`)**: Uses `compileSafeRegex` / `safeRegexTest` for custom regex rules and bounded cache windows.
- **Join Gate (`join-gate/`) & Verification (`verification/`)**: Hardened token validation (`verification/token.ts`), join-action enforcement (`log`, `kick`, `timeout`, `quarantine`), and member fetch fallbacks.
- **Backups (`backups/` & `modules/shared/backup-store/`)**: Hardened snapshot validation, diffing (`diff.ts`), store limits (`store.ts`), and safe restore ordering (`restore.ts`).

---

## 3. Moderation Module Hardening (`modules/moderation/mod/`)

- **Case Pagination (`commands/case.ts`)**: Hardened pagination bounds and filtering for guild moderation cases.
- **Quarantine & Warn Atomicity (`commands/quarantine.ts`, `commands/warn.ts`, `helpers.ts`)**: Atomic lock-guarded state transitions and consistent case creation.
- **Persistent Voice Mute Expiry (`commands/voice.ts`, `helpers.ts`)**: Persistent scheduled/stored `vcmute` expiration handling across restarts.
- **Hierarchy & Permission Checks (`commands/ban.ts`, `commands/kick.ts`, `commands/softban.ts`, `commands/timeout.ts`, `commands/channel.ts`, `commands/purge.ts`, `commands/note.ts`)**: Enforces target/actor/bot hierarchy and permission checks before applying moderation actions.
