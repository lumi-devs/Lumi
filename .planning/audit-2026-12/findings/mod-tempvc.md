# mod-tempvc — Temporary Voice: 583 dead admin lines, zombie channels, and a second voice module

Scope: `modules/utility/tempvc/**`, `agents/domains/tempvc.md`, `packages/db/src/helpers/utility.ts`, `packages/db/prisma/schema.prisma`, `lumi-addons/multi-lounge/**`, `apps/dashboard/src/routes/guilds/[guildId]/modules/[module]/+page.{server.ts,svelte}`, `tests/unit/tempvc-*.test.ts` | Files: 22 | LOC: 3729 (module TS) + ~300 read outside

## Summary (max 6 bullets)

- **583 of admin.ts's 1194 lines (48%) are unreachable.** The "Hub Admin Panel Management" half (`renderTempVcGenerators` … `handleTempVcModuleAction`) is never imported anywhere; tempvc registers no `ModuleAdminDefinition`, so `adminRegistry` never routes to it. One unit test exists solely to test this dead code.
- The module has **three** admin surfaces for the same generator list (`/tempvc admin`, the dead hub panel, and a hardcoded tempvc special-case in the dashboard's *generic* module page) and **three** config read/write paths.
- Ownership is sound in the happy path, but **claim and transfer are unlocked read-modify-write on the `ownerId`**, so two claimants both end up with `ManageChannels`.
- The empty-channel reaper **trusts `guild.channels.cache`**: a cache miss on leave creates a channel that no timer, cron, or sweep will ever delete, and the same cache miss in the sweep deletes *occupied* channels.
- `tempvc_configs` (Prisma model + migrated table + `Guild.tempVcConfig` relation) is **entirely unused** — config actually lives in guild settings JSON.
- `multi-lounge` (578 LOC of logic) duplicates the join→create→empty→delete loop; keep tempvc, fold multi-lounge in as a generator mode.

## Findings

### F1 — Delete the dead Hub Admin Panel half of `admin.ts` (583 lines)
- Severity: high
- Category: bloat
- Where: `modules/utility/tempvc/admin.ts:612-1194`, imports at `admin.ts:26-39` (`backButton`, `cut`, `HubInteraction`, `ModuleActionParams`, `PanelInteraction`, `panelOptions`, `showPanel`, `readModuleConfig`, `writeModuleConfig`, `BotServices`, `ephemeralCard`, `makeErrorCard`, `ModalBuilder`, `ActionRowBuilder`, `TextInputBuilder`, `TextInputStyle`), `tests/unit/tempvc-panel.test.ts:2`
- Problem: `renderTempVcGenerators`, `renderTempVcGenerator`, `renderTempVcRemove`, `tempVcGeneratorModal`, `handleTempVcGeneratorModal`, `handleTempVcModuleAction`, `parseTempVcGenerators` and the `configObject`/`moduleField`/`stringDefault`/`numberDefault`/`generatorTemplate`/`generatorLimit`/`pageNumber` block are exported but imported by nothing in `src/`, `modules/` or `packages/` (verified by repo-wide grep; `src/index.ts:255` only wires `defineModule({ admin })`, which tempvc does not set). The parallel `lumi:tempvc*` custom-id family is never emitted either.
- Fix: **Delete** `admin.ts:612-1194` entirely plus the now-unused imports. Delete `tests/unit/tempvc-panel.test.ts` (it only tests the deleted `parseTempVcGenerators`). admin.ts drops 1194 → ~610 lines.
- Effort: S
- Confidence: high
- Dedupe-key: `tempvc-dead-hub-admin`

### F2 — Drop the unused `tempvc_configs` table and `TempVcConfig` model
- Severity: medium
- Category: bloat
- Where: `packages/db/prisma/schema.prisma:38` (`tempVcConfig TempVcConfig?`), `schema.prisma:197-211`, `packages/db/prisma/migrations/20261025120000_init/migration.sql:166-179,335,386`
- Problem: No code reads or writes `prisma.tempVcConfig` — config is stored in guild settings JSON via `services.config` (`modules/utility/tempvc/config.ts:77,126`). The table carries a FK to `guilds`, a unique index, and a schema relation for nothing.
- Fix: **Delete** the model and the `Guild.tempVcConfig` relation; add a new versioned migration `DROP TABLE "tempvc_configs"` (no idempotent DDL).
- Effort: S
- Confidence: high
- Dedupe-key: `tempvc-unused-config-table`

### F3 — Stop trusting `channels.cache` in the expiration paths (zombie + wrongful-delete bug)
- Severity: critical
- Category: bug
- Where: `modules/utility/tempvc/voice.ts:64-71`, `modules/utility/tempvc/panel.ts:507-517`, `panel.ts:434-455`
- Problem: On owner/member leave, emptiness is decided with `oldState.guild?.channels.cache.get(id)`; when the channel is not cached the whole branch is skipped, so `expiresAt` stays `null` — and `sweepExpiredTempChannels` only lists rows with a non-null `expiresAt`. That channel can **never** be reaped (no timer, no sweep row), yet it still counts against `maxChannels` forever. Inversely, the sweep's own `channel && ... members.size > 0` guard is false when the channel is uncached, so it proceeds to `deleteExpiredTempVoiceChannel`, which never re-checks `members.size` and deletes an occupied channel.
- Fix: In `voice.ts`, always set `expiresAt` on leave (resolve the channel via `resolveGuildVoiceChannel`, treating "not found" as "row is stale → delete the row"). In `sweepExpiredTempChannels`/`deleteExpiredTempVoiceChannel`, re-resolve the channel with `fetch` and abort when `members.size > 0` **inside** the `tempvc:channel:<id>` lock.
- Effort: M
- Confidence: high
- Dedupe-key: `tempvc-cache-miss-expiry`

### F4 — Add a real reconcile sweep; stop failing silently at the channel cap
- Severity: high
- Category: bug
- Where: `modules/utility/tempvc/panel.ts:303-304`, `panel.ts:370-372`, `panel.ts:383-392`, `panel.ts:497-525`, `src/core/clientEvents.ts:124-127`
- Problem: Nothing reconciles DB rows against Discord except the per-user prune inside `createTempVoiceChannelUnlocked` (`panel.ts:246-259`) and the expiry sweep. `guildDelete` does not touch `tempvc_channels`, and rows written before a crash (between `channels.create` and `tempvc.create`, or after a missed `channelDelete`) live forever. Because `count({ guildId })` counts them, a guild can permanently hit `maxChannels` — and when it does, `createTempVoiceChannelUnlocked` returns `null` with **no message, no log**: the member sits in the generator channel and nothing happens. `channels.create` failures (including Discord's 500-channel guild cap) are also swallowed by `catch { return null }`.
- Fix: Add one `reconcile(guildId)` that pages all rows for enabled guilds (`listAll({ guildId, cursor, limit: 200 })`, not a global scan) and drops rows whose channel is gone or occupied-without-ownership; run it at `onLoad` and hourly. Delete rows on `guildDelete` via a module lifecycle hook. On cap/creation failure, `member.send(makeWarningCard(...))` at minimum.
- Effort: L
- Confidence: high
- Dedupe-key: `tempvc-no-reconcile-silent-cap`

### F5 — Replace the per-channel `setTimeout` map with one scheduler task
- Severity: medium
- Category: coherence
- Where: `modules/utility/tempvc/panel.ts:48-99`, `panel.ts:61-83` callers at `voice.ts:57,75`, `panel.ts:283,393,406`, `index.ts:40-46,151-163,198-200`
- Problem: Two independent expiration mechanisms exist — an in-memory `Map` of `unref()`ed timers (up to `maxChannels` × processes; lost on restart, so the cron is the only durable path) and the `*/1 * * * *` sweep. Every mutation site has to remember to call both `scheduleChannelExpiration` and `cancelChannelExpiration`, which is exactly how the cache-miss bug in F3 survived.
- Fix: Delete `channelExpirationTimers`, `scheduleChannelExpiration`, `cancelChannelExpiration`, `clearChannelExpirationTimers`, `MaxTimerDelayMs` and all call sites (~70 lines). Keep `expiresAt` as the single source of truth and move the sweep to a `@lumi/scheduler` interval task every 15s so `emptyTimeoutMs` stays meaningful. Add a `@@index([expiresAt])` (see F10).
- Effort: M
- Confidence: high
- Dedupe-key: `tempvc-timer-vs-scheduler`

### F6 — Serialize claim and transfer, and re-verify `ownerId` under the lock
- Severity: medium
- Category: bug
- Where: `modules/utility/tempvc/interactions.ts:453-483` (claim), `interactions.ts:317-343` (transfer)
- Problem: Both flows read `record.ownerId` from cache, then `updateTempRecord({ ownerId })` (which *does* lock) and then `grantOwner(new)` + `revokeOwner(previousOwner)`. Two simultaneous claims both pass "owner not present", both grant themselves `ManageChannels`, and both revoke the *stale* previous owner — leaving a non-owner with permanent channel-management permissions while the DB names the other. `record.ownerId = targetId` also mutates the cached record before permissions are confirmed.
- Fix: Add a single `transferOwnership(services, channelId, fromOwnerId, toOwnerId)` in `panel.ts` that runs inside `tryWithLock("tempvc:channel:" + channelId)`, re-reads the record, asserts `record.ownerId === expected` and re-asserts the precondition (claimant present / owner absent), then writes and updates overwrites. Have claim and transfer call it.
- Effort: M
- Confidence: medium
- Dedupe-key: `tempvc-owner-race`

### F7 — The channel's posted control panel is a frozen snapshot with a dead Claim button
- Severity: medium
- Category: ui
- Where: `modules/utility/tempvc/panel.ts:407`, `modules/utility/tempvc/ui.ts:102-153`, `voice.ts:45-63`
- Problem: `channel.send(buildControlPanel(...))` posts exactly one persistent panel, and nothing ever re-renders it. Its `Members n / limit` is frozen at creation, and `Claim` is `disabled: !state.ownerPresent` — so after the owner leaves, the only panel in the channel still shows a disabled Claim button and the "OWNER AWAY" badge never appears. Users must guess that `/tempvc panel` refreshes it.
- Fix: Edit that message on owner-leave / member-count change (store the panel `messageId` on the record, or use `channel.messages.fetch` on the last bot message), or drop the in-channel panel entirely and make `/tempvc panel` the single entry point.
- Effort: M
- Confidence: high
- Dedupe-key: `tempvc-stale-panel`

### F8 — Route tempvc config through one config surface with platform invalidation
- Severity: medium
- Category: coherence
- Where: `modules/utility/tempvc/config.ts:23-52,65-107,119-136`, `config.ts:124` (`typeof services.config.set !== "function"` guard), `admin.ts:36-38` (`readModuleConfig`/`writeModuleConfig`)
- Problem: The same guild blob is read through `services.moduleConfig.read(...)`, written through `services.config.set(...)` **and** through `src/admin/panel/moduleSettings.writeModuleConfig`, while a hand-rolled `Map` with a 15s TTL caches the parse. That cache never subscribes to `services.invalidation`, so a generator added on shard 0 stays invisible on other shards for up to 15s; a transient read error is swallowed into `raw = {}`, i.e. **all generators silently vanish** and the empty result is then cached for 15s. The `typeof ... !== "function"` guard is a silent fallback that turns a missing API into "save returned false".
- Fix: Use `services.moduleConfig.read` / `services.moduleConfig.save` only (delete `saveTempVcConfig`'s `services.config` call and the function-type guard), and back the cache with `services.cache.namespace("tempvc:config").getOrLoad(guildId, 15_000, loader)` so invalidation is exact-key and cross-replica. Never cache the `raw = {}` fallback — return the previous entry or throw.
- Effort: M
- Confidence: high
- Dedupe-key: `tempvc-config-cache-bypass`

### F9 — Fold `multi-lounge` into tempvc as a generator mode
- Severity: medium
- Category: coherence
- Where: `lumi-addons/multi-lounge/lounge.ts:1-140`, `lumi-addons/multi-lounge/data.ts:80-222`, `lumi-addons/multi-lounge/index.ts:40-58` vs `modules/utility/tempvc/panel.ts:231-433`
- Problem: Both modules hook `voiceStateUpdate` on a hub channel, create a child channel with a name template, copy category/bitrate/limit, delete it when empty, guard with a per-entity lock + a creation cooldown via `cache.setNx`, and run a reconcile cron. The only real difference is the scaling rule: multi-lounge clones when the base is full and has no ownership/panel; tempvc gives each joiner an owned channel with a control panel. That is a config difference (`mode: "own" | "clone"` per generator), not a second module — and it costs 1531 addon LOC plus a second persistence strategy (multi-lounge uses `moduleData`, tempvc a dedicated table).
- Fix: Keep **tempvc** as the survivor. Add `mode` to `TempVcGeneratorSchema`, port `allBusy`/`nextFreeNumber`/`reconcileGuild` from `lounge.ts` into the generator-creation path, then delete `multi-lounge` (`index.ts`, `lounge.ts`, `data.ts`, `ui.ts`, `commands/lounge.ts`, `tests/lounge.test.ts`). Note the merged module keeps tempvc's `TempVcChannel` table as the single persistence strategy.
- Effort: L
- Confidence: medium
- Dedupe-key: `multi-lounge-vs-tempvc`

### F10 — Index `expiresAt`; stop full-scanning the table every minute per shard
- Severity: medium
- Category: perf
- Where: `packages/db/src/helpers/utility.ts:370-372`, `packages/db/prisma/schema.prisma:214-225`, `modules/utility/tempvc/panel.ts:497-525`
- Problem: `listExpired()` is `findMany({ where: { expiresAt: { not: null, lte: now } } })` with no `take` and no guild scope, on a table whose only indexes are `[guildId]` and `[guildId, ownerId]` — a full table scan plus unbounded row materialisation, executed by the `*/1 * * * *` cron on **every** process/shard, all racing to sweep the same rows. Each row then costs a re-read plus a Redis lock round trip, sequentially.
- Fix: `@@index([expiresAt])`; add `take: 200` and `orderBy: { expiresAt: "asc" }`; take a single `tempvc:sweep` lock before sweeping so one process owns the tick; batch the deletes with `mapWithConcurrency(5)`.
- Effort: S
- Confidence: high
- Dedupe-key: `tempvc-listexpired-scan`

### F11 — One permit gate, one admin surface: drop the hand-rolled check and the dashboard special case
- Severity: medium
- Category: coherence
- Where: `modules/utility/tempvc/index.ts:82-95`, `modules/utility/tempvc/access.ts:7-58`, `admin.ts:259-266`, `apps/dashboard/src/routes/guilds/[guildId]/modules/[module]/+page.server.ts:33-42,157-181,360-440`, `apps/dashboard/src/routes/guilds/[guildId]/modules/[module]/+page.svelte`
- Problem: `tempvc.admin` is enforced by a bespoke `canUseTempVcAdmin` helper (which itself re-reads `services.config.get(guildId, "enforcePermits")` on every interaction) from two call sites, instead of `CommandDefinition.requiredPermit`, and the dashboard hardcodes a tempvc-only generator editor — `TempVcModuleName`, `isTempVc`, `GeneratorActionError`, a `tempvc:` key in page data — inside the route that renders *every* module. Three UIs, three validation paths (`TempVcConfigSchema`, `parseTempVcGenerators`, dashboard inline checks) for one config blob.
- Fix: Declare `requiredPermit: "tempvc.admin"` on the `/tempvc` `CommandDefinition` (keeping the `enforcePermits` toggle inside `@lumi/permits`, not here), delete `access.ts` and its two call sites. Move the dashboard generator editor out of the generic route into a module-owned component so the generic page stays generic, and let it write through the same `TempVcConfigSchema`.
- Effort: M
- Confidence: medium
- Dedupe-key: `tempvc-permit-and-admin-surfaces`

### F12 — Untested: the paths that actually break
- Severity: low
- Category: test
- Where: `tests/unit/tempvc-cache.test.ts`, `tests/unit/tempvc-race.test.ts`, `tests/unit/tempvc-panel.test.ts`
- Problem: Coverage is creation + cache; nothing covers `voice.ts` at all, so the F3 zombie path and the occupied-channel delete are invisible to CI, as are concurrent claim (F6) and the cap behaviour (F4).
- Fix: Add tests: (a) leave with a channel absent from `guild.channels.cache` still writes `expiresAt`; (b) sweep with an occupied but uncached channel does not delete; (c) two interleaved claims leave exactly one owner in the DB *and* in overwrites; (d) `count >= maxChannels` emits a user-facing notice; (e) `guildDelete` removes rows.
- Effort: M
- Confidence: high
- Dedupe-key: `tempvc-untested-expiry`

## Long tail

- `ids.ts:4-61`: `TempVcIds` and `TempVcPrefixes` are two hand-maintained parallel string tables (~60 lines); derive prefixes from `TempVcIds` with a marker or match once in `handlePanelInteraction`.
- `interactions.ts:721-728` + `admin.ts:464`: `TempVcPrefixes.adminRemove` (`tempvc:admin:remove:`) is a prefix of `adminRemoveConfirm`; correctness depends purely on the order of `if` blocks — switch to exact-match dispatch.
- `admin.ts:1078` `if (!channelId || !SnowflakePattern.test(channelId))` — `channelId` is `string`, so the first test is dead.
- Two snowflake validators: `isSnowflake` (`@lumi/foundation`) and `admin.ts:616 SnowflakePattern` — keep the former.
- `ui-admin.ts:15-18` `clip`/`code` duplicate `cut` from `src/admin/panel/common.ts`; `ui.ts:26` `limitLabel` vs. direct `String(limit)` in `ui-admin.ts:36`.
- `interactions.ts:569` `refreshNotice(interaction, managed, "")` — pass `undefined`.
- `config.ts:10-11` `ConfigCacheMaxEntries` eviction is insertion-ordered, not LRU (no re-insert on hit) — if F8 is applied this disappears.
- `panel.ts:337` `{number}` is the guild-wide row count + 1, so names duplicate after deletions; F4's reconcile makes this stable only by accident.

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `modules/utility/tempvc/admin.ts:612-1194` (+ lines 26-39 imports) | Hub admin panel half; no importer anywhere, tempvc registers no `admin` definition | none — verified by repo-wide grep; F1 |
| `tests/unit/tempvc-panel.test.ts` (33 lines) | Only exercises `parseTempVcGenerators`, which only the dead code uses | none |
| `packages/db/prisma/schema.prisma:197-211` + `:38` + new drop migration | Unused `tempvc_configs` table and relation | none, but needs a versioned migration |
| `modules/utility/tempvc/panel.ts:48-99` + call sites | `setTimeout` map superseded by the scheduler sweep | low — F5 replaces it with a 15s task first |
| `lumi-addons/multi-lounge/` (1531 LOC incl. tests) | Duplicate of tempvc's join-create-delete loop; survives as a `mode` | medium — needs F9 port before removal |
| `modules/utility/tempvc/access.ts` | Replaced by `requiredPermit` + `@lumi/permits` | low — F11 |
| `modules/utility/tempvc/config.ts:119-136` `saveTempVcConfig` | Third config write path; fold into `moduleConfig.save` | low — 1 call site (`admin.ts:126`) |

## Do-not-touch

- `panel.ts:353-368` — the owner overwrite deliberately does **not** set `@everyone`, so the channel inherits the category's overwrites. This is intentional private-category behaviour, not a missing-permission bug.
- `panel.ts:240` `if (!guild || member.user.bot) return null` — bots must not spawn temp channels; keep even though it silently no-ops.
- `voice.ts:22` `oldState.channelId === newState.channelId` early return is the mute/deafen fast path and is load-bearing for the hot event.
- `panel.ts:46` `check` on `services.moduleName ?? TempVcModuleName` in `config.ts:79` — the three-arg `moduleConfig.read` is correct: `key` defaults to `moduleName`, and both resolve to `tempvc`, matching the dashboard's `configKey`.
- `interactions.ts:93-107` `assertOwnerOrManage` granting every `ManageChannels` holder full control of any temp channel is the documented product behaviour (panel footer states it).
- `config.ts:82-88` / `96-103` fallback-to-defaults on a bad blob: keep the *fail-open parse*, but do not cache it (see F8) — do not replace it with a hard throw, which would brick join-to-create on one malformed field.
