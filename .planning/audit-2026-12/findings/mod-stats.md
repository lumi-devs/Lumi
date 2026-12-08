# mod-stats — Server Stats module (`modules/community/stats`)

Scope: `modules/community/stats/**` (incl. `tests/`), `packages/db/src/helpers/stats.ts`, `packages/db/prisma/schema.prisma` (stats models), `agents/domains/stats.md`, `apps/dashboard/src/routes/guilds/[guildId]/stats/+page.server.ts`, `src/core/ConfigService.ts`, `packages/module-kit/src/helpers.ts` | Files: 18 | LOC: 3766

## Summary (max 6 bullets)

- Every non-bot message in an enabled guild costs **one Postgres upsert** on the gateway hot path: no batching, no delta buffer, no concurrency cap.
- Voice sessions live only in a module-global `Map` and are flushed **only** on state change/leave/unload — a long session flushes hundreds of minute-upserts at once, and a restart silently discards the whole session.
- Every render loads all four stat families (~24 queries, 13 of them from `loadGuildTotals`) regardless of subcommand; `/stats top` re-runs the message/voice aggregation a second time (~28 queries).
- No PNG cache, no cooldown, no render concurrency limit: each button press re-renders a 1280×900 canvas synchronously and re-fetches the guild icon over the network.
- Boost/unboost events are recorded and totalled but never rendered anywhere; the dashboard re-implements the same numbers from raw Prisma tables and ignores module enablement.
- `statsCard.ts` is the largest of four hand-rolled canvas card renderers in the repo (stats 652, shop 221, balance 175, rank 145) with duplicated background/header/icon/footer code and untimed `loadImage`.

## Findings

### F1 — Batch message counters; stop writing to Postgres per message
- Severity: critical
- Category: perf
- Where: `modules/community/stats/tracking.ts:131-146`, `packages/db/src/helpers/stats.ts:132-150`
- Problem: Each `messageCreate` awaits `getStatsConfig`, then performs a single-row `upsert(... count: {increment: 1})`. In a 50 msg/s guild that is 50 round trips/second all targeting the same `(guild,channel,user,hour)` row, serialized by row locks; the dispatcher does not await listeners (`src/core/modules.ts:887-902`), so there is also no back-pressure, no cap and no coalescing.
- Fix: keep a per-process `Map<"guildId:channelId:userId:bucketStart", count>` and flush every 15-60s (piggyback the existing `stats:snapshot` task or a new `stats:flush`) with a batched `INSERT ... ON CONFLICT DO UPDATE SET count = count + excluded.count` (one `$executeRaw` per ≤500 rows); flush on `onUnload`/shutdown. Add `concurrency`/`cooldownSeconds` is not enough here — batching is required.
- Effort: M
- Confidence: high
- Dedupe-key: stats-per-message-db-write

### F2 — Flush voice sessions on a timer, and chunk the minute-slice upserts
- Severity: high
- Category: bug
- Where: `modules/community/stats/tracking.ts:32-53`, `tracking.ts:85-95`, `modules/community/stats/index.ts:19-35`
- Problem: A session's `startedAt` is only consumed on leave/move/member-leave/unload. A user who stays in voice 6h produces 360 slices pushed through `Promise.all` in one burst (`tracking.ts:42-52`) — 360 concurrent upserts against 360 rows; a bot restart in between loses the entire session, and there is no periodic flush task to bound either the burst or the loss.
- Fix: add a `stats:voice-flush` task (every 5 min) that closes+reopens active sessions at "now" (write the elapsed slice, reset `startedAt = now`), and flush slices via `mapWithConcurrency(slices, 8, ...)` from `@lumi/module-kit` instead of unbounded `Promise.all`.
- Effort: M
- Confidence: high
- Dedupe-key: stats-voice-session-no-periodic-flush

### F3 — Drop in-flight voice sessions when the module is disabled for a guild
- Severity: medium
- Category: bug
- Where: `modules/community/stats/tracking.ts:61-63`, `modules/community/stats/index.ts:77-80`, `packages/module-runtime/src/loader.ts:615-636`
- Problem: `setEnabled(false)` only adds the guild to `guildsDisabled`; modules stay loaded, so `onUnload` never runs and the guild's sessions are never closed. Sessions recorded before disable stay in `voiceSessions`; when stats is re-enabled and the user finally leaves, `splitMinutesBetween(session.startedAt, now)` counts the entire disabled window — voice time that was explicitly turned off.
- Fix: on the disable transition (module load/unload hook or the enablement service), call `flushVoiceSessions(services, Date.now(), guildId)`; if no hook exists, at minimum clamp in `closeVoiceSession` (`startedAt = Math.max(session.startedAt, lastEnabledAt)`) — better: add a guild-disable hook to `ModuleDefinition` rather than special-casing.
- Effort: S
- Confidence: medium
- Dedupe-key: stats-voice-session-disable-leak

### F4 — Load per-subcommand data instead of everything (~24 queries per render)
- Severity: high
- Category: perf
- Where: `modules/community/stats/render.ts:225-245`, `modules/community/stats/queries.ts:145-189`, `queries.ts:399-411`, `queries.ts:471-473`
- Problem: `loadViewData` always runs `loadGuildTotals` (1 event scan + 4 lookbacks × 3 aggregates = 13 queries), `loadMessageStats` (4), `loadVoiceStats` (4) and `loadSnapshotStats` (3) — ~24 queries for `/stats status`, which renders none of the message/voice data. `/stats top` then calls `loadTopStats`, which re-runs `loadMessageStats`/`loadVoiceStats` with identical arguments (+4). Each of those is a `groupBy` over up to 60 days of hourly buckets, and `findSnapshotsSince` + `findSnapshotSummarySince` both return the full 60-day/10-minute snapshot series (2 × 8640 rows).
- Fix: drive the load set from `state.sub` (status → snapshots only; messages/voice → that family + totals; top → one family with the requested group field + totals); pass the already-loaded `MessageStats`/`VoiceStats` into `loadTopStats` instead of reloading; compute the four averages with a single SQL `avg` per lookback window rather than shipping 8640 rows and looping in JS (`queries.ts:251-330`).
- Effort: M
- Confidence: high
- Dedupe-key: stats-render-loads-everything

### F5 — Cache rendered PNGs, rate-limit renders, and bound `loadImage`
- Severity: medium
- Category: perf
- Where: `modules/community/stats/statsCard.ts:240-247`, `statsCard.ts:555-639`, `modules/community/stats/commands.ts:45-49`, `commands.ts:265-267`
- Problem: Every reply/refresh/toggle/page press rebuilds a 1280×900 canvas and PNG-encodes it on the main thread (blocking the event loop for all shards in this process), and `loadImage(payload.iconUrl)` fetches the guild icon/avatar over HTTP with no timeout or size cap. `/stats` declares no `cooldownSeconds`/`concurrency` and the button path has no limiter, so one user can hold the loop.
- Fix: memoize the PNG buffer in `services.cache` keyed `stats:card:<guildId>:<sub>:<view>:<lookback>:<page>:<target>:<floor(now/60s)>` with ~60s TTL and skip both queries and rendering on a hit; add `cooldownSeconds: 5, concurrency: 2` to `statsCommand` and a per-user button cooldown via `claimCooldown`; replace `loadImage(url)` with `safeFetchImage` (module-kit) into a `Buffer` and `loadImage(buffer)`.
- Effort: M
- Confidence: high
- Dedupe-key: stats-no-render-cache

### F6 — Batch retention deletes and give `stats_events` a `created_at` index
- Severity: medium
- Category: perf
- Where: `packages/db/src/helpers/stats.ts:187-209`, `packages/db/prisma/schema.prisma:582-593`
- Problem: The daily purge runs four unbounded `deleteMany` calls in parallel; on a large deployment each is a multi-million-row delete with a long transaction and bloat, and `StatsEvent` has no standalone `createdAt` index (`@@index([guildId, createdAt])` cannot serve `createdAt < cutoff`), so that delete is a full table scan every night.
- Fix: delete in batches (`WHERE id IN (SELECT id ... WHERE <cutoff> LIMIT 5000)` looped until 0 rows, or a `chunk` loop by time window); add `@@index([createdAt])` to `StatsEvent` via a new versioned migration.
- Effort: S
- Confidence: high
- Dedupe-key: stats-retention-unbatched

### F7 — Dashboard stats page duplicates the module and ignores enablement/permit
- Severity: medium
- Category: coherence
- Where: `apps/dashboard/src/routes/guilds/[guildId]/stats/+page.server.ts:1-70`, `apps/dashboard/src/routes/guilds/[guildId]/stats/+page.svelte`
- Problem: The page queries `statsSnapshot`/`statsMessageBucket`/`statsVoiceBucket`/`statsEvent` directly, hardcodes a 7-day window, and never checks `GuildModule` enablement or the `stats.view` permit — so a guild with stats disabled still sees a populated stats page whose numbers are computed by a second, untested implementation of the same aggregation (and which ignores `ignoredChannels` semantics only because the buckets are pre-filtered).
- Fix: add an `rpcRoutes` handler to the stats module (`GET /stats/summary?guildId&range`) that returns the same payload the card uses, and have the dashboard consume that; gate the page/nav entry on module enablement, and drop the direct Prisma stats queries from the dashboard.
- Effort: M
- Confidence: high
- Dedupe-key: dashboard-stats-bypasses-module

### F8 — Delete the four local service-interface shims and logger casts
- Severity: low
- Category: bloat
- Where: `modules/community/stats/snapshots.ts:6-10`, `retention.ts:5-7`, `config.ts:12-17`, `commands.ts:212-221`, `commands.ts:269-275`, `render.ts:414-422`, `snapshots.ts:91-98`
- Problem: Four narrower re-declarations of `ModuleServices` exist only so these helpers can be called with partial mocks, and three of them then do `services as { observability?: { logger?: { warn?: ... } } }` with `?.` chains — even though `ModuleServices.observability.logger` is non-optional (`packages/module-kit/src/types.ts:125`) and `index.ts:74` calls it directly. The casts make real log failures silent, which is exactly what a "no silent fallback" rule forbids.
- Fix: delete `SnapshotServices`, `RetentionServices`, `ConfigServices` and the inline casts; take `ModuleServices` and call `services.observability.logger.warn(...)`. Tests pass a `createMockModuleServices()` object, which already satisfies the full type.
- Effort: S
- Confidence: high
- Dedupe-key: stats-partial-service-shims

### F9 — Stop recording boost events that are never rendered (or render them)
- Severity: low
- Category: bloat
- Where: `modules/community/stats/queries.ts:26-27`, `queries.ts:158`, `queries.ts:177-184`, `modules/community/stats/tracking.ts:177-198`
- Problem: `totals.boosts`/`totals.unboosts` are computed on every render (from a 60-day `listEvents` scan) and used by no view — `grep` finds no reader outside `queries.ts`. `StatsEvent` rows of type `boost`/`unboost` are written forever and never surfaced anywhere, while `agents/domains/stats.md` claims boost statistics are shown.
- Fix: either add a Boosts box to `buildMembersPayload`/`buildStatusPayload` (one line each, use `totals.boosts`) or delete the boost/unboost branches from `memberUpdateListener` and `loadGuildTotals` and drop `boosts`/`unboosts` from `GuildTotals`.
- Effort: S
- Confidence: high
- Dedupe-key: stats-boost-events-unrendered

### F10 — Bucket once, not twice with two different origins
- Severity: low
- Category: bug
- Where: `packages/db/src/helpers/stats.ts:108-117`, `modules/community/stats/queries.ts:200-218`
- Problem: `sliceSeries` already groups `bucket_start` into `bucketSeconds` aligned to the **epoch**, then `aggregateSeries` re-buckets those rows into the same width aligned to `start` (`now - lookback`). The two grids are offset by the fractional epoch offset, so chart points are shifted by up to one bucket and the first/last points mix adjacent windows.
- Fix: have `sliceSeries` return raw per-hour (or per-minute) rows and let `aggregateSeries` do the only bucketing, or align the SQL bucket origin to the requested `start` (`floor((epoch - startEpoch)/w)`).
- Effort: S
- Confidence: medium
- Dedupe-key: stats-double-bucketing

### F11 — Clamp paging in the button state and disable Next on the last page
- Severity: low
- Category: ui
- Where: `modules/community/stats/render.ts:195-219`, `modules/community/stats/queries.ts:477-484`
- Problem: `Next` is never disabled and increments the raw `state.page`, while clamping happens only inside `loadTopStats`. Clicking Next past the end re-renders the clamped last page with a growing `state.page`, so the user must press Prev several times before anything changes.
- Fix: carry `totalPages` into the action-row builder (or clamp in the button handler with a cheap count query) and set `disabled: state.page >= totalPages` on Next; clamp `page` in `parseStatsId` against a stored max or in `handleStatsButton` after the first load.
- Effort: S
- Confidence: high
- Dedupe-key: stats-top-next-unclamped

### F12 — Add tests for the tracking/retention paths that actually break
- Severity: medium
- Category: test
- Where: `modules/community/stats/tests/stats.test.ts:1-162`, `tests/listeners.test.ts:1-25`
- Problem: The only tests cover pure `ranges.ts` math and one button-ownership guard. Nothing exercises the hot path, so F1-F3 and F5 are all invisible to CI.
- Fix: add cases with `createMockModuleServices()`: (a) two messages in the same hour produce `count: 2` on one bucket, and a bot message in an ignored channel produces none; (b) a voice session spanning 3 minute boundaries writes `[30,60,10]` seconds split across buckets; (c) `flushVoiceSessions` after a simulated restart writes the elapsed slice and clears the map; (d) `handleVoiceStateUpdate` with stats disabled leaves no session behind; (e) `purgeOldStats` is invoked with `now - 90d`.
- Effort: M
- Confidence: high
- Dedupe-key: stats-tracking-untested

## Deletion candidates (table)
| path | reason | risk |
| --- | --- | --- |
| `modules/community/stats/queries.ts:136-143` (`seriesFromRows`) | one-line wrapper around `aggregateSeries`, 2 call sites | none |
| `modules/community/stats/queries.ts:116-117` (`HourMs`, `DayMs`) | duplicates of `ranges.ts:10-13` consts; move to `ranges.ts` and import | none |
| `modules/community/stats/queries.ts:15-18` (`Counter`) | structurally identical to `RankedEntry` (`ranges.ts:207`); keep one | none |
| `modules/community/stats/queries.ts:103-114` (`TopStats.allEntries`, `TopStats.total`) | never read by any view | none |
| `modules/community/stats/retention.ts` (`RetentionServices`, `RetentionResult`, pass-through) | 22-line file that only computes a cutoff and forwards; fold into `index.ts` task handler | none |
| `modules/community/stats/config.ts:12-17` (`ConfigServices`) + `moduleName ?? StatsConfigKey` fallback | `services.moduleName` is never set for module services, so the branch is dead; use `ModuleServices` | none |
| `"overview" \| "chart"` repeated 6× (`render.ts:56`, `statsCard.ts:68`, `views/shared.ts:180,197`, `views/leaderboards.ts:34,147`) | export one `StatsView` type from `statsCard.ts` | none |
| `modules/community/stats/snapshots.ts:12-23` (`SnapshotCounts`) vs `packages/db/.../stats.ts:14-25` (`StatsSnapshotCounts`) | identical 10-field shape declared twice across the package boundary; keep the db one | none |
| `modules/community/stats/views/index.ts` (barrel) | 7 re-exports with zero consumer outside `render.ts`; import from the two real modules | none |

## Do-not-touch
- **No stat channels / channel renames.** `agents/domains/stats.md:53` is accurate: there is no stat-channel feature, so there is nothing to rate-limit against Discord's 2-renames-per-10-minutes budget. Do not add one; the snapshot-based `/stats status` view is the replacement.
- **Sessions in a module-global `Map` (`tracking.ts:19`)** — intentional in-memory design; the bug is the missing flush (F2/F3), not the storage.
- **`loadGuildTotals` fanning out 4 lookbacks in parallel (`queries.ts:163-186`)** — deliberate; the problem is *when* it is called (F4), not that it computes all ranges.
- **`bucketStart` using epoch-floored UTC buckets** — correct and tested (`tests/stats.test.ts:47-52`); UTC-only is a documentable choice, not a timezone bug.
- **`double-counting on shard restart`** — not possible: a restart loses sessions (under-count, F2), it never replays them.
- **`services.permits.explainPermit` failure → deny (`commands.ts:211-221`)** — fail-closed is correct; only the swallowing `catch` type cast is wrong (F8).
