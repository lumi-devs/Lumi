# pkg-db — `@lumi/db`: dead persistence stacks, dead tables, no GC

Scope: `packages/db/src/**` (16 files), `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/**` (21), `packages/db/package.json`, `scripts/sync-prisma.ts`, plus consumers in `src/core/{modules,loader,ConfigService,ModuleManager,guildSync}.ts`, `packages/module-kit/src/{data,types,testing}.ts`, `modules/**` (greps) | Files: 45 | LOC: ~5,300

## Summary (max 6 bullets)

- The whole scoped-data stack (`ScopedDataStore` + `moduleData` helper, ~1,500 LOC) has **3 production call sites**, and every one of them is broken: user/global scope writes `guild_id = 'global'`, which violates the FK added in `20261111120000_module_data`.
- Three tables (`leveling_configs`, `economy_configs`, `tempvc_configs`) and one column (`guild_modules.config`) have **zero readers and zero writers** — config actually lives in `Guild.settings` via `ConfigService`.
- `module_data.expires_at` has an index and no sweeper: expired rows are only deleted when that exact key is read again. No retention job exists anywhere in `src/`.
- `audio_history` is written by nothing (`recordHistory` has zero callers), so `/audio history` is a permanent empty state.
- Schema carries ~12 provably redundant indexes and one missing hot index (`leveling_users(guild_id, total_xp)` for rank).
- `@lumi/db` re-implements a second Redis cache stack (`CacheFacade` + `TieredRecordCache`) alongside `@lumi/cache`/`@lumi/redis`, with un-namespaced keys.

## Findings

### F1 — Scoped `user()`/`global()` data cannot be persisted at all (FK violation, silently swallowed)
- Severity: critical
- Category: bug
- Where: `packages/module-kit/src/data.ts:365`, `packages/module-kit/src/data.ts:371`, `packages/db/prisma/migrations/20261111120000_module_data/migration.sql:22`, `modules/community/audio/player.ts:311-323`, `modules/community/audio/player.ts:528-530`
- Problem: `user(id)` maps to `guild(guildId="global")` and `global()` likewise; nothing anywhere creates a `guilds` row with id `global` (no seed, no migration). `module_data.guild_id` has `FOREIGN KEY → guilds(id)`, so every `set()` there throws 23503. `player.ts` wraps the write in `catch {}` ("Best-effort session persistence"), so audio session restore silently never works and the failure is invisible.
- Fix: unless F2 lands, drop the FK and make `guild_id` nullable with a `scope` discriminator (`guild|user|global`) + partial unique indexes. With F2 landing, delete the scopes and give audio a real table (`audio_sessions`) keyed by guildId.
- Effort: S (delete) / M (keep)
- Confidence: high
- Dedupe-key: module-data-global-scope-fk

### F2 — Delete the scoped-data layer and 75% of `moduleData.ts`: 3 production calls, 12 dead methods
- Severity: high
- Category: bloat
- Where: `packages/module-kit/src/data.ts:1-379`, `packages/db/src/helpers/moduleData.ts:1-1105`, `packages/module-kit/src/types.ts:132`, `src/core/modules.ts:453-458`, `packages/module-runtime/src/loader.ts:232-234`, `modules/moderation/mod/commands/voice.ts:107,214,233,296`
- Problem: production users are exactly `moduleData.list/set/delete` (one module: mod VC-mute) plus `services.data.global()` in audio (F1, broken). `get`, `getMany`, `incr`, `incrBounded`, `take`, `takeIf`, `count`, `deleteTarget`, `deleteModule`, `deleteForUser`, `deleteForGuildUser` have **zero non-test callers**; `deleteForGuildUser` (823-845) is a byte-identical duplicate of `deleteTarget` (763-785). The file also carries its own L1 map, singleflight, epoch counter and Redis version-key scheme — a second cache stack with the same bugs as `@lumi/cache`.
- Fix: delete `packages/module-kit/src/data.ts`, `ScopedDataStore`/`TypedDataStore` from `types.ts`, `view.data` in `modules.ts:453` and `loader.ts:232`, and `packages/db/tests/module-data.test.ts`. Replace the one live consumer with a `moderation_voice_mutes` table (guildId,userId,expiresAt,caseId) + the existing scheduler; delete the audio session persistence (restore-on-boot is a nicety, not a contract). Net: −1,500 LOC, −1 table.
- Effort: L
- Confidence: high
- Dedupe-key: scoped-data-dead-stack

### F3 — Drop `leveling_configs`, `economy_configs`, `tempvc_configs` and `guild_modules.config`
- Severity: high
- Category: bloat
- Where: `packages/db/prisma/schema.prisma:105-119`, `:141-158`, `:197-212`, `:96`, `:36-38`, `:40`; `packages/db/src/helpers/leveling.ts:1-88` (no `levelingConfig`), `src/core/ConfigService.ts:46-52`
- Problem: greps over `packages/db/src`, `src`, `modules`, `apps` find **no** read or write of `prisma.levelingConfig`, `prisma.economyConfig`, `prisma.tempVcConfig` or `guildModule.config`. All three modules read config through `getEconomyConfig`/`getLevelingConfig` → `ConfigService` → `Guild.settings` JSON. The tables (and their cascade FKs and `Guild` relations at 36-40) are pure dead weight that still costs 3 `ON DELETE CASCADE` checks per guild delete.
- Fix: one migration dropping the three tables and `ALTER TABLE guild_modules DROP COLUMN config`; remove the three `Guild` relations and the dead `config @default("{}")` field.
- Effort: S
- Confidence: high
- Dedupe-key: dead-config-tables

### F4 — No GC for expired `module_data` rows, and no retention for left guilds
- Severity: high
- Category: bug
- Where: `packages/db/src/helpers/moduleData.ts:361-401` (only lazy delete), `:847-902` (`list` filters, never deletes), `:1090-1103` (`count` filters), `packages/db/prisma/schema.prisma:295` (`@@index([expiresAt])` exists for a sweeper that does not exist), `src/index.ts:318-324` (the only registered cron: `addons-autoupdate`), `src/core/guildSync.ts:46-54` (`markLeft` only stamps `left_at`)
- Problem: `@@index([expiresAt])` was clearly added for a sweep, but there is no job. Rows written by `incr({ttlMs})` (rate limits/cooldowns) are never read again under the same key, so they live forever; `list()` renders "active" views correctly while the table grows unbounded. Departed guilds only get `left_at`, so all guild-scoped rows persist indefinitely.
- Fix: register one core scheduler job (5 min): batched `DELETE FROM module_data WHERE expires_at IS NOT NULL AND expires_at < now() - interval '1 day' LIMIT 5000` loop; add a second daily job deleting rows for `guilds.left_at < now() - 30 days` (explicit delete, not relying on cascade since the guild row is never removed). Same sweep for `audio_history` (F5).
- Effort: S
- Confidence: high
- Dedupe-key: module-data-no-gc

### F5 — `audio_history` is appended by nobody; the history command is dead
- Severity: medium
- Category: bug
- Where: `packages/db/src/helpers/audio.ts:108-116`, `packages/db/prisma/schema.prisma:765-779`, `modules/community/audio/commands.ts:935`
- Problem: `recordHistory` has zero call sites in the repo (`grep recordHistory` → definition only), while `commands.ts:935` reads `getHistory`. So `/audio history` always renders empty, and the table is an unused, unbounded schema (one row per play by design).
- Fix: either call `recordHistory` from the track-start path (and add the F4 sweep), or delete `audio_history`, `recordHistory`, `getHistory` and the history command branch. Pick one; today it is both.
- Effort: S
- Confidence: high
- Dedupe-key: audio-history-unwritten

### F6 — Idempotent DDL in migrations (forbidden) and a missing rollback story
- Severity: medium
- Category: bug
- Where: `packages/db/prisma/migrations/20261205010000_add_audio_tables/migration.sql:2,18,32,47,50,53,56` (+ `DO $$ ... IF NOT EXISTS` at the FK block); also `20261026110000_drop_security:1-2`, `20261026112000_drop_xp_per_minute_vc:1`, `20261029120000:1-2`, `20261029130000:1-2`
- Problem: `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` / `DROP ... IF EXISTS` violates the "versioned migrations only, never idempotent DDL" invariant: it hides drift and makes a partially-applied migration look successful. The audio migration is hand-written (not Prisma-generated) and also uses `DO $$` blocks instead of `ADD CONSTRAINT`.
- Fix: regenerate `add_audio_tables` from `prisma migrate dev` so it emits plain `CREATE TABLE` / `ADD CONSTRAINT`; accept that the four historical `DROP ... IF EXISTS` files stay (rewriting applied history is worse) but add a note in `agents/` that new migrations must be generated.
- Effort: S
- Confidence: high
- Dedupe-key: migration-idempotent-ddl

### F7 — ~12 redundant indexes; drop them
- Severity: medium
- Category: perf
- Where: `packages/db/prisma/schema.prisma:547-548`, `:371-372`, `:83-84`, `:491,496`, `:99-100`, `:65-67`, `:465-466`, `:235-236`, `:414-415`, `:620-621`, `:222-223`, `:604-605`
- Problem: exact/prefix duplicates: `stats_snapshots` unique `(guild_id,captured_at)` + identical index; `tickets` `(guild_id,status)` is a prefix of `(guild_id,status,closed_at)`; `permit_assignments(permit_id)` is a prefix of unique `(permit_id,target_type,target_id)`; `role_menu_messages(message_id)` duplicates `@unique`; `guild_modules(guild_id)`, `permits(guild_id)`, `role_menu_groups(guild_id)`, `afk_entries(guild_id)`, `ticket_blacklist(guild_id)`, `voice_roles(guild_id)` are all prefixes of an existing `@@unique([guild_id, …])`; `role_menu_options(group_id)` likewise; `tempvc_channels(guild_id)`/`(guild_id,owner_id)` where `channel_id` is already unique. Every one costs a write per row.
- Fix: delete those 12 index definitions in one migration; keep `permit_assignments(guild_id)` (not covered by its uniques). Re-check with `EXPLAIN` on `tickets` after removing `(guild_id,status)`.
- Effort: S
- Confidence: high
- Dedupe-key: redundant-indexes

### F8 — Missing index makes level-rank a guild-wide count scan
- Severity: medium
- Category: perf
- Where: `packages/db/src/helpers/leveling.ts:63-67`, `packages/db/prisma/schema.prisma:133-136`, caller `modules/community/leveling/index.ts:85`
- Problem: `rank()` is `count({ where: { guildId, totalXp: { gt } } })`, but the only composite indexes are `(guild_id,level)`, `(guild_id,xp)`, `(guild_id,voice_minutes)`. Postgres must scan every member row of the guild (10k–500k rows) on every rank command; `addXp` also writes `total_xp` on every message, so this is a hot path.
- Fix: add `@@index([guildId, totalXp])` and drop `@@index([guildId, level])` if nothing filters by level (it does not in `packages/db`).
- Effort: S
- Confidence: high
- Dedupe-key: leveling-rank-index

### F9 — Four config stores and two cache stacks inside one package pair
- Severity: medium
- Category: coherence
- Where: `src/core/ConfigService.ts:29-137` (`Guild.settings`), `packages/db/prisma/schema.prisma:96` (`guild_modules.config`), `packages/db/prisma/schema.prisma:280-297` (`module_data`), `packages/db/src/cache.ts:47-285` (`CacheFacade`), `packages/db/src/cache.ts:312-405` (`TieredRecordCache`), `packages/db/src/helpers/audio.ts:16-32` (a *third* facade instance with its own breaker), `packages/cache/src/cache.ts` (`NamespacedCache`)
- Problem: guild config can be written via `Guild.settings` (canonical, used by every module), `guild_modules.config` (dead), `module_data` blobs (audio sessions) and per-domain config tables (dead). Caching has two implementations with independent singleflight/breaker/negative-cache semantics, and `CacheFacade` keys are un-namespaced (`module-data:…`, `audio:cfg:…`, `lock:…`) which is exactly what `@lumi/cache` exists to prevent.
- Fix: canonical store = `Guild.settings` via `ConfigService`; delete the other three (F3). Canonical cache = `@lumi/cache` `NamespacedCache`; delete `TieredRecordCache` and `CacheFacade`, porting `audio.ts` to `cache.namespace("audio")` and `takeLock` to module-kit's existing lock helpers.
- Effort: L
- Confidence: medium
- Dedupe-key: config-and-cache-duality

### F10 — `module_data` L1 invalidation is O(4096) per write and its epoch counter disables `getMany` caching
- Severity: low
- Category: perf
- Where: `packages/db/src/helpers/moduleData.ts:163-214` (`invalidateL1Target`/`Module`/`User` full-map scans), `:516-528` (`epochBefore` / `canWriteCache`), `:39-40`
- Problem: every `set`/`incr` on a target walks the whole 4096-entry map (and, for `deleteForUser`, parses every inflight key string). `mutationEpoch` is process-global, so any unrelated mutation between the DB read and the cache write suppresses all L2 writes for that batch — under load `getMany` effectively stops caching.
- Fix: obsolete once F2 deletes the file; if the file survives, index the L1 map by `guildId|module|target` prefix and use a per-target epoch.
- Effort: M
- Confidence: high
- Dedupe-key: module-data-l1-scan

### F11 — Connection pool is a single unsized `pg.Pool`; no PgBouncer posture
- Severity: low
- Category: perf
- Where: `packages/db/src/index.ts:24-45`
- Problem: `new Pool({ connectionString })` uses the driver default `max: 10`. With the cluster/worker/dashboard each opening their own process pool, and `@prisma/adapter-pg` using prepared statements, the stack silently assumes a direct-connection Postgres (transaction-mode PgBouncer breaks the prepared-statement cache and the `advisory`/`$queryRaw` paths). Pool size is not configurable and no `statement_timeout`/`idleTimeoutMillis` is set, so a slow query pins a connection forever.
- Fix: read `PG_POOL_MAX`/`PG_STATEMENT_TIMEOUT_MS` from env with sane defaults (max 10/shard, statement_timeout 15s), document the "direct connection or session-mode pooler" requirement, and log `pool.totalCount` into the existing metrics server.
- Effort: S
- Confidence: medium
- Dedupe-key: db-pool-posture

### F12 — Tests cover the dead API, not the live path
- Severity: medium
- Category: test
- Where: `packages/db/tests/module-data.test.ts:326-470` (642 LOC of L1/singleflight/takeIf tests), `packages/db/tests/cache-security.test.ts`
- Problem: 642 LOC exercise methods with zero production callers, while the 3 methods modules actually call (`list`/`set`/`delete` from the VC-mute sweep) and the FK/scope behaviour that F1 breaks are untested. There is no test that `set()` with an unregistered guild id fails, no test that `list()` skips expired rows across guilds, and no test for the missing sweeper.
- Fix: replace the file with integration tests against the real schema: (a) `set` on `guild_id='global'` must throw (documents F1 or its fix), (b) `list({moduleName, key})` excludes expired rows and paginates by `after`, (c) the new GC job deletes only expired rows, (d) economy `transfer` under concurrent debit (already atomic — lock it in).
- Effort: M
- Confidence: high
- Dedupe-key: db-tests-dead-api

## Proposed `@lumi/db` split (owner asked for concrete names)

Keep the schema/migrations in one package (one database), split the *code* by domain via subpath exports so ownership is explicit and no module can import another domain's repo:

- `@lumi/db` — `client.ts` (pool, Prisma, `connectDatabase`/`disconnectDatabase`), `context.ts`, `cache-facade` re-export. ~150 LOC.
- `@lumi/db/tickets` ← `helpers/tickets.ts` (484)
- `@lumi/db/economy` ← `helpers/economy.ts` (605)
- `@lumi/db/moderation` ← `helpers/moderation.ts` (194) + `verification.ts` (40)
- `@lumi/db/roles` ← `helpers/roles.ts` (375) + `roleMenus.ts` (109)
- `@lumi/db/community` ← `helpers/leveling.ts` (88) + `utility.ts` (384) + `audio.ts` (127, minus the local facade)
- `@lumi/db/analytics` ← `helpers/stats.ts` (315)
- **delete** `helpers/moduleData.ts` (1105), `cache.ts`’s `TieredRecordCache` (94), `scripts/sync-prisma.ts` (26, a bun-hoisting workaround)

Result: 5,165 → ~3,000 LOC, no god-file over 500 lines, one cache implementation.

## Deletion candidates (table)
| path | reason | risk |
| --- | --- | --- |
| `packages/db/src/helpers/moduleData.ts` (1105) | 3 production calls; 12 dead methods; duplicate of `deleteTarget` at 823-845 | med — move mod VC-mute to a real table first |
| `packages/module-kit/src/data.ts` (379) | no functional consumer; user/global scope is broken (F1) | med — same migration as above |
| `packages/db/tests/module-data.test.ts` (642) | tests dead API only | low |
| `leveling_configs`, `economy_configs`, `tempvc_configs` tables + `guild_modules.config` column | zero reads/writes repo-wide | low |
| `packages/db/src/helpers/audio.ts:108-116` `recordHistory` + `audio_history` table | never called; command reads an always-empty table | low (or wire it up instead) |
| `packages/db/src/cache.ts:287-405` `TieredRecordCache` (94) | duplicate of `@lumi/cache` | med — audio + security helpers use it |
| `packages/db/src/cache.ts:5-285` `CacheFacade` (405) | un-namespaced reimplementation of `@lumi/cache` | high — port `takeLock`/`incrBy` first |
| 12 redundant indexes (F7) | exact/prefix duplicates | low |
| `scripts/sync-prisma.ts` (26) | workaround for bun `.prisma` hoisting, copies client dirs on every run | low — verify `prisma generate` on a clean install |

## Do-not-touch
- `modules/community/stats/retention.ts` and `modules/community/tickets/ticket-service.ts:200-217` — real retention jobs; the missing ones are `module_data`/`audio_history`, not these.
- `stats.ts:97-119` `Prisma.raw` usage — table/column names are validated against `SeriesTables`/`SeriesColumns`/`SeriesFilterColumns` sets; not injectable.
- `economy.ts` `transfer`/`debit`/`transferBank` — conditional `updateMany` + `$transaction` is the correct race-free pattern; do not "simplify" into read-then-write.
- `takeIf`/`incrBounded` raw SQL (`moduleData.ts:678-1088`) — genuinely atomic; delete with F2, never reimplement in JS.
- `ConfigService.mutate` Serializable-with-retry — correct for the JSON-blob setting store; a per-key table would be nicer but it is not a bug.
