# addon-thread-cleaner — Thread Cleaner addon audit

Scope: `thread-cleaner/**` (config.ts, constants.ts, index.ts, state.ts, listeners/*, tasks/cleanup.ts, manifest.json, README.md, tests/*) + read-only cross-checks in `packages/module-kit/src/{lock,types,testing}.ts`, `packages/db/src/{cache,helpers/moduleData}.ts`, `packages/scheduler/src/index.ts`, `src/core/modules.ts`, `src/index.ts` | Files: 11 | LOC: 686

## Summary (max 6 bullets)

- **No `EmbedBuilder` / `embeds:` / banned imports** — contract-clean (`@lumi/module-kit`, `zod`, `discord.js` only). No `dataLifecycle` is defensible: only thread/channel snowflakes are stored.
- Blast radius is bounded: it only ever **archives/locks**, never deletes, and only tracks threads whose parent was in `enabledChannelIds` at creation. A misconfig cannot wipe a server's messages.
- The sweep is **structurally wrong for a clustered deploy**: it enumerates `client.guilds.cache` (partial per shard) under a *global* scheduler lock, so one cluster sweeps only its own shards each tick.
- The selection predicate (`dueAt <= now`) is **not pushed into the query**; every tick reads up to 5 000 full JSON rows per guild to act on ≤ a handful, and page scanning is unbounded while work is capped at 100 globally.
- Config is only read at creation: dropping a channel from `enabledChannelIds` does **not** stop its already-tracked threads; raising the duration does not shorten deadlines; enabling does nothing to existing threads.
- Tests mock out exactly the predicate that matters (single-row `list` stub) — they assert plumbing (read/write counters), not selection, retry, paging or budget fairness.

## Findings

### F1 — Make scheduled tasks cluster-aware; this sweep only sees one cluster's shards
- Severity: high
- Category: bug (coherence with core)
- Where: `thread-cleaner/tasks/cleanup.ts:136-142`; CROSS `src/core/modules.ts:911-918`, `packages/scheduler/src/index.ts:113-126`, `src/index.ts:44-71`
- Problem: The bot runs N cluster processes, each with a shard subset (`assignedShards`). `services.client.guilds.cache` therefore holds only that process's guilds, while `DistributedScheduler` takes a *global* lock `scheduler:<jobName>` so exactly one cluster runs the job per tick. Net effect: per-guild sweep interval is multiplied by the cluster count, and `offset`/`budget` math is computed against a random partial guild list. Affects every `TaskDefinition` in the repo (reminders, temp-roles, tempvc, stats, autorecovery…).
- Fix: suffix the registered job name with the cluster id (`${moduleName}:${task.name}:${CLUSTER_ID}`) in `src/core/modules.ts:911` so each cluster sweeps its own shards in parallel, and expose the cluster id on `ModuleServices` if any task needs it. No addon change required after the core fix.
- Effort: S
- Confidence: high
- Dedupe-key: scheduler-job-cluster-lock

### F2 — Push the due-time predicate into the query; stop re-reading 5 000 rows to do 1 archive
- Severity: high
- Category: perf
- Where: `thread-cleaner/tasks/cleanup.ts:85-126` (scan loop), `:17-20` (ScanLimit/BatchLimit), `:146-159` (budget division); `packages/db/src/helpers/moduleData.ts:847-893`
- Problem: `moduleData.list` orders by `targetId` and cannot filter on `value.dueAt`, so every tick each guild re-reads up to `ScanLimit = 5_000` full JSON rows, then the inner loop breaks at `work >= budget` and discards the rest. With 1 000 guilds, `budget = ceil(100/1000) = 1`: a guild with 500 due threads is swept at ~1 thread / 50 min (~17 days to drain), while paying a 5 000-row read each turn. Conversely, when *nothing* is due the `while` loop pages to the end of the guild with no page cap, holding the guild lock for a full index scan every 5 minutes.
- Fix: encode `dueAt` into the record key so the scan reads only due records (`list({ guildId, moduleName, prefix: "due:" })` keysets in due order, then `get`/`take` the state), or add a bounded `valueFilter`/`dueBefore` to `ModuleDataQuery`. Also add a page cap per sweep (`done ||= pages >= 4`) and raise `BatchLimit` into the hundreds now that reads are cheap.
- Effort: M
- Confidence: high
- Dedupe-key: module-data-no-predicate-pushdown

### F3 — Re-check config at sweep time so un-configuring a channel actually stops cleanup
- Severity: high
- Category: bug
- Where: `thread-cleaner/tasks/cleanup.ts:110-125`, `thread-cleaner/listeners/thread-create.ts:17-18`, `thread-cleaner/state.ts:6`
- Problem: `enabledChannelIds` and `action` are consulted only when a thread is created. `parentId` is persisted but **never read by any code path**, so removing a forum/channel from the config leaves every already-tracked thread slated for archive; raising `inactiveDurationMinutes` never shortens existing deadlines; enabling the module on an existing server does nothing until a brand-new thread appears (no backfill), while the README reads as if the config is live.
- Fix: in `processThread`, read config once per sweep and `deleteThreadState` (without touching Discord) when `current.parentId` is no longer in `enabledChannelIds`; keep `parentId` for exactly this. Add a one-shot backfill on `/thread-cleaner enable` or on config write that lists active threads in the newly-enabled parents.
- Effort: M
- Confidence: high
- Dedupe-key: thread-cleaner-config-drift

### F4 — A failing `setLocked` strands the record in a 15-minute retry loop forever
- Severity: high
- Category: bug
- Where: `thread-cleaner/tasks/cleanup.ts:48-51`, `:53-71`; `thread-cleaner/config.ts:8`
- Problem: `lock` action awaits `channel.setLocked(true)` *before* `setArchived(true)` with no per-step handling. A thread type that cannot be locked, a missing **Manage Threads**, or an already-locked private thread throws, so the archive never happens; the generic catch re-arms `dueAt = now + 15 min` with no attempt bound. Result: one permanent warn log per failing thread every 15 minutes, indefinitely, and the thread is never cleaned.
- Fix: wrap each mutation separately — `await channel.setLocked(true).catch(...)` then always attempt `setArchived(true)`; classify `50001/50013` (missing access/permission) and drop the state with a single warning instead of retrying, or disable the guild's sweep after k consecutive permission failures. Add an attempt counter to `ThreadState` and drop after e.g. 3.
- Effort: S
- Confidence: high
- Dedupe-key: thread-cleaner-infinite-retry

### F5 — Debounce with `claimCooldown`, not raw `setNx` + `.catch(() => true)`
- Severity: high
- Category: bug (coherence with `@lumi/module-kit`)
- Where: `thread-cleaner/listeners/message-create.ts:24-28`
- Problem: `services.helpers.cache.setNx` returns `false` (it does **not** throw) whenever the facade is non-distributed/Redis-less — `packages/db/src/cache.ts:225-226`. So the `.catch(() => true)` fail-open intent is dead on that path: the handler `return`s early, activity never extends the deadline, and active threads get archived while people are talking in them. It also bypasses the namespaced `services.cache` contract. `claimCooldown(services, key, ttlMs)` (already exported from `@lumi/module-kit`) is the canonical helper: distributed `setNx` + took-value compare + local fallback.
- Fix: replace the `setNx` block with `const claim = await claimCooldown(services, `${ModuleName}:extend:${guildId}:${threadId}`, ExtensionMarkerTtlMs); if (!claim.ok && claim.remainingMs > 0) return;` and delete `ExtensionMarkerTtlMs`'s manual key building.
- Effort: S
- Confidence: high
- Dedupe-key: setnx-false-fail-closed

### F6 — Add a preview/report surface and clear the lock on unarchive
- Severity: medium
- Category: ui
- Where: `thread-cleaner/index.ts:17` (`commands: []`), `thread-cleaner/config.ts:7-8`, `thread-cleaner/tasks/cleanup.ts:48-52`
- Problem: A moderation-category module that mass-archives threads has no `/` command, no dry-run, no Components V2 report, and no modlog case — the only feedback is a server log line. `inactiveDurationMinutes: 1` + `action: lock` is one dashboard keystroke away from locking and archiving every active thread in a forum, with zero preview or undo. Because `lock` is never released, unarchiving a thread still leaves it locked (members cannot post), and it will be re-locked and re-archived on the next cycle.
- Fix: add `/thread-cleaner status` (scanned / due next 24 h / last run), `/thread-cleaner preview` (first N threads that would be affected, `ephemeralCard`) and `/thread-cleaner run` with `requiredPermit` + confirmation; emit one `services.modlog.createCase` per sweep batch ("archived N threads in #parent"). Also `setLocked(false)` in the `ThreadCreate` unarchive path, or only lock without archiving.
- Effort: M
- Confidence: high
- Dedupe-key: thread-cleaner-no-preview

### F7 — Take the thread lock in `ThreadCreate`; it races the sweep's delete
- Severity: medium
- Category: bug
- Where: `thread-cleaner/listeners/thread-create.ts:28-35` vs `thread-cleaner/tasks/cleanup.ts:27`, `:52`
- Problem: `thread-create` writes state with no `threadLockKey` lock, while `processThread` holds that lock across `read → fetch → archive → deleteThreadState`. An unarchive landing in that window writes a fresh `dueAt`, then the sweep deletes it: the thread is archived anyway and its tracking record is gone, so it is never cleaned again (and, conversely, a failed `setArchived` leaves an untracked thread). Also `_newlyCreated` is discarded (`:9`), so an unarchive is treated as a creation and the `action` is re-captured from current config, contradicting README:19.
- Fix: wrap the `set` in `withKeyLock(services, threadLockKey(guildId, thread.id), …)`; branch on `newlyCreated` (unarchive = re-arm and keep the stored `action`, or ignore).
- Effort: S
- Confidence: medium
- Dedupe-key: thread-create-unlocked-write

### F8 — Gate the `ThreadDelete` cleanup on module enablement
- Severity: low
- Category: perf
- Where: `thread-cleaner/listeners/thread-delete.ts:5-12`
- Problem: Every thread deletion in every guild of the bot issues a `prisma.moduleData.deleteMany` plus `dropCache` (`packages/db/src/helpers/moduleData.ts:748-761`) even for guilds that have never enabled the module. On a 100 k-guild bot that is a DB write + Redis message per thread deletion for zero benefit.
- Fix: add `if (!thread.guildId || !services.modules.isEnabled(thread.guildId, ModuleName)) return;`. Safe because the sweep already untracks records whose thread is missing (`cleanup.ts:43-46`), so nothing stale survives a disable/enable cycle.
- Effort: S
- Confidence: high
- Dedupe-key: thread-delete-ungated-write

### F9 — Tests never exercise the selection predicate
- Severity: medium
- Category: test
- Where: `thread-cleaner/tests/thread-cleaner.test.ts:56-75` (`list` stubbed to a single record), `:233-318`
- Problem: The only cleanup tests cover the per-guild lock and the archived-cache shortcut; the `list` stub always returns exactly one entry, so keyset paging, `done` detection, budget division, `dueAt > now` skipping and schema-repair deletion are all untested. `threadCreate`/`threadDelete` have no tests at all, and `:35-37` reaches into `base.helpers.cache.distributed` with a cast, so lock behaviour is asserted against mock internals.
- Fix: add tests for (a) `dueAt` in the future leaves state + makes no `channels.fetch`; (b) `action: "lock"` calls `setLocked` before `setArchived`; (c) two-page `list` (cursor echoed, no duplicate processing); (d) non-enabled `parentId` untracks without an API call; (e) `50013` failure does not reschedule; (f) `thread-create` skips a non-enabled parent and re-arms on unarchive; (g) `newlyCreated=false` keeps the stored action.
- Effort: M
- Confidence: high
- Dedupe-key: thread-cleaner-tests-predicate-gap

### F10 — Drop the dead state fields and the redundant default export
- Severity: low
- Category: bloat
- Where: `thread-cleaner/state.ts:6,9`, `thread-cleaner/config.ts:13`, `thread-cleaner/index.ts:24-27`
- Problem: `createdAt` is written and never read anywhere; `parentId` is only read to write it back (until F3). `DefaultConfig` exists solely to be spread at `config.ts:20`, and `onLoad` returning `[]` / an empty `onUnload` are contract padding.
- Fix: delete `createdAt` from `ThreadStateSchema` (stored records fail `safeParse` and are dropped by `cleanup.ts:114-118`, so no migration is needed); keep `parentId` and use it per F3; inline `ConfigSchema.parse({})` at the `readTypedConfig` call; leave `onLoad`/`onUnload` minimal but do not `return []` where a `Disposer[]` of `[]` is implied by the type — either is fine, just not both patterns across addons.
- Effort: S
- Confidence: high
- Dedupe-key: thread-cleaner-dead-fields

### F11 — Validate `enabledChannelIds` as snowflakes with a bound
- Severity: low
- Category: security (input validation)
- Where: `thread-cleaner/config.ts:6`
- Problem: `z.array(z.string().min(1))` accepts arbitrary strings and unbounded length from the dashboard, so garbage IDs pass silently and a pasted 10 k-entry list is loaded on every message extension and every sweep (`getConfig` per message-create call).
- Fix: `z.array(z.string().refine(isSnowflake)).max(200).default([])`, using `isSnowflake` from `@lumi/module-kit`; mirror `maxItems` in `manifest.json` `configFields`.
- Effort: S
- Confidence: high
- Dedupe-key: enabled-channel-ids-unvalidated

### F12 — Verdict: keep it an addon, do not promote to first-party
- Severity: nit
- Category: coherence
- Where: `thread-cleaner/manifest.json:6` (`category: "Moderation"`), `thread-cleaner/index.ts:9-28`
- Problem/argument: **For first-party:** pure infrastructure with no commands, no UI, no permits, no DB access; its only real defect (F1) is unfixable from an addon; and its natural home is `modules/moderation/` next to the other sweep-style modules. **Against:** "first-party" confers no privilege here (all modules are toggleable, enablement is `GuildModule`), the 686 LOC is four small files with zero duplication against `modules/`, and promotion would only relocate the same sweep while inviting a command/admin-panel surface that the addon contract already supports. Promotion buys nothing the core task fix (F1) does not.
- Fix: keep the addon; fix F1 in core so *every* task is cluster-correct; if a command surface is added (F6), keep it in the addon.
- Effort: S
- Confidence: medium
- Dedupe-key: thread-cleaner-first-party-question

## Deletion candidates (table)

| path | reason | risk |
| --- | --- | --- |
| `thread-cleaner/state.ts:9` `createdAt` | written, never read by any path | none — invalid stored records are auto-dropped by `cleanup.ts:114-118` |
| `thread-cleaner/config.ts:13` `DefaultConfig` | single use, inlined at `:20`; no other importer | none |
| `thread-cleaner/listeners/message-create.ts:24-28` marker key construction | replaced wholesale by `claimCooldown` | none |
| `thread-cleaner/index.ts:24-25` `onLoad` body | `return []` is a no-op; type already implies an empty disposer list | none |

## Do-not-touch

- **No `dataLifecycle`** — only thread/parent snowflakes and deadlines are stored, no user IDs; README:27 gives the correct rationale.
- **Archive-only semantics** — the module never deletes messages or threads; this is the right safety posture and should not be "upgraded" to deletion.
- **Per-guild `withTryKeyLock` despite the global scheduler lock** — still required because `scheduler.lockTtlMs` defaults to 60 s and a long sweep can outlive it (`packages/scheduler/src/index.ts:120-126`).
- **`configFields` duplicating the zod schema** — required by the `apiVersion: 2` contract; do not collapse into one source.
- **`ScanLimit = 5_000`** — matches `MaxLimit` in `packages/db/src/helpers/moduleData.ts:885`; the number is not the bug, the missing predicate is (F2).
