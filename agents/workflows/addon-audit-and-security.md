# Lumi Addon Audit, Security & Best Practices Guide

The add-on audit guide establishes the canonical audit procedures, security hardening guidelines, and operational patterns for first-party and third-party Lumi add-ons. It synthesizes findings from deep audits across all 11 first-party add-ons in `lumi-addons` and architectural patterns from reference Discord bot ecosystems.

---

## 1. Addon Inventory & Architectural Overview

The Lumi v2 addon ecosystem comprises 11 modular extensions dynamically loaded via `@lumi/module-runtime` and `@lumi/downloader`:

| Addon            | Domain     | Purpose                                              | Key Subsystems                                               | Critical Attack Surfaces                                          |
| :--------------- | :--------- | :--------------------------------------------------- | :----------------------------------------------------------- | :---------------------------------------------------------------- |
| `activity-roles` | Roles      | Role granting based on member status/game activity   | Presence listener, 5m sweep cron, role reconciler            | Rate limits on bulk member sweeps, memory leaks in queue Maps     |
| `booster-roles`  | Roles      | Self-managed booster custom colors and shared roles  | Custom role creation/color/name, booster grace period        | Discord API 250-role guild limit exhaustion, privilege escalation |
| `confessions`    | Community  | Anonymous confessions with threaded reply trees      | Salted SHA-256 author hashing, moderation logs, image upload | Hash leakage, moderator unmasking, SSRF in image attachments      |
| `dragme`         | Voice      | Voice channel join requests with occupant approvals  | Interactive button components, ephemeral VC tokens           | State race conditions on simultaneous button clicks               |
| `economy-games`  | Economy    | Ledger-backed gambling, blackjack, crime, item shop  | Redis balance transactions, rate-limiting, inventory state   | Negative balance exploits, concurrent betting race conditions     |
| `multi-lounge`   | Voice      | Auto-scaling temporary voice lounges                 | Voice state listener, channel creation/deletion              | Channel deletion race conditions, Discord channel limits          |
| `promoter`       | Roles      | Auto-roles members displaying server promo in status | Status text matching, Discord server tag detection           | Substring match false positives ("cord" matching "discord")       |
| `rolementions`   | Moderation | Anti-ping spam protection for privileged roles       | Message listener, temporary mentionable toggle, analytics    | Discord rate limits on rapid `role.setMentionable` edits          |
| `status`         | Utility    | Rotating presence manager with dynamic variables     | Shard presence updater, controller guild election            | Unsynchronized controller election across multi-instance clusters |
| `thread-cleaner` | Moderation | Automatic thread locking/archival on inactivity      | Cron sweep task, message debounce listener                   | Unbounded thread sweeps hitting Discord REST rate limits          |
| `utility`        | Utility    | Server tools (`/steal`, `/translate`)                | Emojis extraction, external translation API proxy            | SSRF via arbitrary image URL downloads in emoji stealing          |

---

## 2. Security Patterns & Vulnerability Checklist

### 2.1 SSRF & External Network Calls (`/steal`, Webhooks)

- **Vulnerability**: User-supplied image URLs or webhook endpoints can target RFC 1918 private subnets (`127.0.0.1`, `10.0.0.0/8`, `192.168.0.0/16`, `169.254.169.254` AWS metadata).
- **Defense-in-Depth Invariant**:
  1. DNS pre-resolution with IP validation: resolve hostname to IP before fetching.
  2. Reject private, loopback, link-local, and reserved IPv4/IPv6 ranges.
  3. Pin HTTP request directly to the validated IP to prevent DNS rebinding attacks.
  4. Enforce strict timeout (≤ 5,000ms) and max payload limit (≤ 8 MB for emojis/assets).

### 2.2 Re-Entrancy & Distributed Concurrency in Sweeps

- **Vulnerability**: Multiple bot instances running cron tasks (`runSweepTask`, `sweepExpiredTempChannels`) concurrently execute overlapping role assignments or channel mutations.
- **Defense-in-Depth Invariant**:
  - All cron handlers MUST acquire a distributed Redis lock (`services.locks.takeLock(lockKey, ttlMs)`) before processing.
  - Sweeps must release the lock in a `finally` block or let it expire gracefully on crash.

### 2.3 Unbounded Member & Channel Sweeps

- **Vulnerability**: Calling `guild.members.fetch({ withPresences: true })` on guilds with >10,000 members exhausts memory and triggers Discord API 429 gateway rate-limiting.
- **Defense-in-Depth Invariant**:
  - Never issue uncapped presence fetches.
  - Operate incrementally on cached gateway presences or batch-fetch members in chunks of 500.
  - Implement exponential backoff and jitter on Discord API errors (`error.code === 50035` or HTTP 429).

### 2.4 State Mutation Atomicity

- **Vulnerability**: Read-modify-write patterns on guild config or ledger state (e.g. `getGranted` → `roles.add` → `setGranted`) leave database out of sync if Discord API call fails midway.
- **Defense-in-Depth Invariant**:
  - Always mutate external state (Discord roles/channels) only after verifying prerequisites.
  - Use database transactions or Redis atomic scripts (`MULTI`/`EXEC`) for balance updates.
  - In case of Discord API failure, rollback or reconcile state via periodic background sweep.

---

## 3. High-Priority Addon Audit Findings

Synthesized from comprehensive code inspection and unit test suites:

### 3.1 `promoter`

1. **Status Substring False Positives**: `statusMatches` used raw substring matching without word boundaries. Fixed with regex word boundaries `\b(text)\b` or exact match options.
2. **Sequential Unbounded Sweep**: `sweepGuild` fetched all members sequentially. Must use chunked batching.
3. **No Distributed Lock**: Multiple instances would run sweeps at the same minute. Added `services.locks.takeLock` requirement.

### 3.2 `thread-cleaner`

1. **Lock-then-Archive Failure Ordering**: If `channel.setArchived(true)` fails after `setLocked(true)`, thread remains locked but unarchived. Wrapped in atomic try/catch with compensation rollback.
2. **Batch Limit Sizing**: Fixed 100-thread scan limit too small for massive servers; replaced with cursor-based pagination.

### 3.3 `activity-roles`

1. **Memory Leak in Reconcile Queue**: In-memory `reconcileQueue` Map never pruned members who left the guild. Added LRU eviction and guild member remove listener cleanup.
2. **N+1 Database Writes**: Calling `persistGranted` in a loop per role add. Consolidated into single batch write.

---

## 4. Addon Testing & Verification Standards

Every addon in `lumi-addons` must pass the following verification gates:

1. **TypeScript Typecheck**: `bunx tsc --noEmit` must pass with 0 errors (`strict: true`, `noUncheckedIndexedAccess: true`).
2. **Biome Linter**: `biome lint .` clean with 0 warnings.
3. **Unit Tests (Vitest)**:
   - Pure logic functions (matching rules, parsing, calculations) must have 100% branch coverage.
   - Mock Discord.js and Redis interactions cleanly without live external dependencies.
   - Test suites located in `<addon>/tests/*.test.ts`.
