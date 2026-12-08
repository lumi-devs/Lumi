# Temporary Voice Channels (`modules/utility/tempvc`)

Join-to-create temporary voice channels with per-channel ownership controls, two-tier caching, durable expiration, per-guild reconciliation, and Discord Components V2 UI.

---

## 1. Module Architecture

```
modules/utility/tempvc/
├── index.ts          # defineModule("tempvc"), /tempvc command, listeners (voiceStateUpdate, interactionCreate, channelDelete, guildDelete), tempvc-sweep + tempvc-reconcile tasks
├── voice.ts          # handleVoiceStateChange: join-to-create, owner-leave delete, empty-channel expiry, rejoin expiry cancel, panel refresh
├── panel.ts          # Core lifecycle: TempVcConfigSchema, createTempVoiceChannel, transferOwnership, deleteTempVoiceChannel, expiration timers, sweepExpiredTempChannels, reconcileGuildTempChannels, refreshChannelPanel, controlState
├── reconcile.ts      # reconcileGuild / reconcileAllGuilds / cleanupGuild: per-guild drift repair and guildDelete cleanup
├── config.ts         # L1 guild config cache (15s TTL, 2k max) with O(1) generatorsByChannelId Map, getTempVcConfigWithGenerators, saveTempVcConfig
├── interactions.ts   # handleTempVcInteraction: routes panel buttons/selects/modals, ownership claim/transfer via transferOwnership, trust/block/kick, runDiscordMutation
├── ui.ts             # Components V2 cards: controlPanelCard, bitrateCard, memberActionCard, deleteConfirmCard
├── ui-admin.ts       # Components V2 admin cards: adminPanelCard, generatorManageCard, generatorRemoveCard, configPanelCard
├── generator-panel.ts # handleAdminInteraction: generator CRUD, category & module settings management
├── ids.ts            # TempVcIds builders, TempVcPrefixes constants, stripPrefix helper
├── modals.ts         # showTextModal helper for rename / user-limit / config modals
└── reply.ts          # showCard helper (update -> editReply -> reply fallback for Components V2)
```

---

## 2. Two-Tier Caching & Request Coalescing

### A. Channel Record Cache (`@lumi/db`)

- `packages/db/src/helpers/utility.ts` (`helpers.utility.tempvc.findChannel`) uses `createTieredRecordCache<CachedTempVcRecord>` from `packages/db/src/cache.ts`. A record is `{ guildId, channelId, ownerId, panelMessageId, expiresAt }`.
  - **L1 (in-memory)**: bounded `Map` (`maxEntries: 5_000`), `positiveTtlMs: 60_000`, `negativeTtlMs: 30_000`.
  - **L2 (Redis)**: key prefix `lumi:tempvc:ch:<channelId>`.
  - **Negative caching**: non-managed regular voice channels are cached as `null` (`__null__` sentinel in Redis) for 30s so repeated `voiceStateUpdate` events do not hit PostgreSQL.
  - **Write-through**: `create`, `update`, `compareAndSetOwner`, `delete`, `deleteByOwner`, and `deleteByGuild` update or clear `tempVcCache` immediately after the Prisma operation.
  - **Singleflight**: concurrent `getOrLoad(channelId, loader)` calls for the same key share a single in-flight Promise.
- Ownership changes never trust this cache: `compareAndSetOwner` is a conditional `updateMany({ where: { channelId, ownerId: expectedOwnerId } })` and a `count === 0` result invalidates the key.

### B. Guild Config L1 Cache (`config.ts`)

- `getTempVcConfigWithGenerators(services, guildId)` caches parsed `TempVcConfig` + a pre-built `generatorsByChannelId: ReadonlyMap<string, TempVcGenerator>` for **15 seconds** (`ConfigCacheTtlMs = 15_000`, `ConfigCacheMaxEntries = 2_000`).
- Provides **O(1)** generator lookup on hot `voiceStateUpdate` paths and avoids re-running `TempVcConfigSchema.parse(...)` on every event.
- `saveTempVcConfig` writes through to `setCachedConfig`; `onUnload` calls `clearConfigCache()`.

---

## 3. Lifecycle Guarantees

- **Mute / Deafen / Stream Early Exit (`voice.ts`)**: `handleVoiceStateChange` immediately returns if `oldState.channelId === newState.channelId`, avoiding config reads, DB/cache lookups, and lock acquisition on mute/deafen/video/stream toggles.
- **`channelDelete` Cleanup (`index.ts`)**: `onChannelDeleteListener` cancels any pending in-memory expiration timer (`cancelChannelExpiration`) and deletes the DB/cache record if a managed temp VC is deleted externally.
- **`guildDelete` Cleanup (`index.ts` → `reconcile.ts`)**: `cleanupGuild` deletes every `tempvc_channels` row for the guild (`deleteByGuild`) and cancels that guild's pending timers.
- **Expiration never depends on `channels.cache` (`voice.ts`, `panel.ts`)**:
  - On owner-leave with `ownerLeaveDelete`, the channel is deleted; if that fails, `expiresAt` is persisted and a timer armed.
  - On any other leave the channel is re-resolved through `resolveGuildVoiceChannel` (cache **then** `fetch`). A channel that no longer exists means the row is stale and is deleted; a still-occupied channel only refreshes the panel; an empty channel gets `expiresAt = now + emptyTimeoutMs` **unconditionally**, so an uncached channel can no longer leak forever.
  - `tempvc-sweep` (`*/1 * * * *`) takes one `scheduler.scopedName("tempvc:sweep")` lock (one sweep per replica per tick, matching the scheduler contract that every replica runs the job for its own shard set), pages `listExpired()` with `take: 200` ordered by `expiresAt`, skips rows whose guild is not in this replica's `client.guilds.cache`, and for each remaining row re-acquires `tempvc:channel:<channelId>`, re-reads the record, re-fetches the channel with `force: true`, and aborts when `members.size > 0` before deleting. Deletes run with `mapWithConcurrency(…, 5)`. `tempvc_channels.expires_at` is indexed.
  - Exact `setTimeout` timers (`unref()`ed, capped at `MaxTimerDelayMs`) remain as a sub-minute accelerator; `expiresAt` in PostgreSQL is the source of truth.
  - A guild missing from `client.guilds.cache` is never treated as "channel gone": expiry and deletion paths return early instead of deleting another shard's rows.
- **`transferOwnership` (`panel.ts`)**: the only ownership mutation path, shared by claim and transfer. Under `tempvc:channel:<channelId>` it re-resolves the channel, re-asserts the precondition (`requireTargetPresent`, `requireOwnerAbsent`), performs the `compareAndSetOwner` CAS, then revokes the previous owner before granting the new one; a permissions failure rolls the row back. Two concurrent claims yield exactly one `ok` (the other is `busy` or `conflict`), so no channel ever has two `ManageChannels` owners.
- **`maxPerUser > 1` Support (`panel.ts`)**: `createTempVoiceChannelUnlocked` loads `listOwned(guildId, member.id)`, prunes any orphaned DB rows whose Discord channels no longer exist, and only redirects the member to an existing channel when `validOwned.length >= config.maxPerUser`.
- **Capacity and creation failures are reported (`panel.ts`)**: hitting `maxChannels` or a rejected `channels.create` logs a warning and DMs the member a `makeWarningCard` ("Channel limit reached" / "Channel not created") instead of returning `null` silently.
- **Private Category Permission Inheritance & Placement (`panel.ts`)**: `guild.channels.create(...)` defaults `parent` to `generatorChannel?.parentId`, places new channels directly after the last generator in that category, supports single-pass `{user}` / `{number}` template replacement, and only adds an explicit overwrite for `member.id` (without overriding `@everyone`), so Discord inherits the parent category's permission overwrites.
- **Serialized Locks (`panel.ts`)**: Channel creation uses `withTryKeyLock` (`@lumi/module-kit`) on `tempvc:create:<guildId>:<memberId>` (20s TTL), record updates/deletions use `withKeyLock` on `tempvc:channel:<channelId>` with a 1.5s deadline, and panel edits coalesce on `tempvc:panel:<channelId>`.
- **Reconcile (`reconcile.ts`, `panel.ts`)**: `reconcileGuildTempChannels` pages `listGuildPage(guildId, cursor)` (200 rows, `id`-ordered) after one `guild.channels.fetch()` per guild, deletes rows whose channel is gone or is not a voice channel, and heals empty channels that have no `expiresAt`. It runs on `onLoad` (`reconcileAllGuilds`, concurrency 4) and hourly via `tempvc-reconcile` (`0 * * * *`) for guilds where the module is enabled. Guilds absent from `client.guilds.cache` are never reconciled, so a shard never deletes another shard's rows.

---

## 4. Components V2 UI (`ui.ts`, `ui-admin.ts`, `interactions.ts`)

- Built with `@lumi/ui` (`makeCard`, `makeInfoCard`, `makeWarningCard`, `settingsCard`, `confirmCard`, `row`, `createActionButton`, `createStringSelectMenu`, `createUserSelectMenu`) — no `EmbedBuilder`.
- **Persistent in-channel panel**: creation posts one panel and stores its id in `tempvc_channels.panel_message_id`; owner/member changes call `refreshChannelPanel` and edit that message (posting a replacement only when the message is gone), so the member count and the Claim button stay current. The panel renders the owner line + avatar thumbnail, member count, limit, bitrate and access state; a refresh keeps the same shape and only swaps the accent (info → warning when locked, muted when hidden) plus an optional notice line.
- **Quick-action buttons** (Row 1 of `controlPanelCard`, exactly four): Lock/Unlock, Hide/Unhide, Rename (modal), and Claim (enabled/highlighted when `ownerPresent` is false).
- **More actions select menu** (Row 2 of `controlPanelCard`): Set Limit (modal), Set Bitrate (`bitrateCard` with presets filtered by `guild.maximumBitrate`), Kick, Trust, Untrust, Block, Unblock, Transfer Ownership (`memberActionCard`), and Delete Channel (`deleteConfirmCard`).
- **Admin cards are settings cards**: `adminPanelCard`, `generatorManageCard` and `configPanelCard` use `settingsCard` with grouped sections; `generatorRemoveCard` and `deleteConfirmCard` use `confirmCard` (danger accent, Cancel first).
- **Honest error reporting**: `runDiscordMutation` catches Discord API errors and surfaces `replyError(interaction, "Action failed", ...)` instead of reporting false success; `deleteTempVoiceChannelUnlocked` aborts DB deletion if `channel.delete()` fails; ownership outcomes are reported as `conflict` / `precondition` / `busy` / `failed` instead of a generic success.
