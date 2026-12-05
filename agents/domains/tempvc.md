# Temporary Voice Channels (`modules/utility/tempvc`)

Join-to-create temporary voice channels with per-channel ownership controls, two-tier caching, exact expiration timers, and Discord Components V2 UI.

---

## 1. Module Architecture

```
modules/utility/tempvc/
├── index.ts          # defineModule("tempvc"), /tempvc command, listeners (voiceStateUpdate, interactionCreate, channelDelete), tempvc-sweep cron
├── voice.ts          # handleVoiceStateChange: join-to-create, owner-leave delete, empty-channel expiry, rejoin expiry cancel
├── panel.ts          # Core lifecycle: TempVcConfigSchema, createTempVoiceChannel, deleteTempVoiceChannel, expiration timers, sweepExpiredTempChannels, controlState
├── config.ts         # L1 guild config cache (15s TTL, 2k max) with O(1) generatorsByChannelId Map, getTempVcConfigWithGenerators, saveTempVcConfig
├── interactions.ts   # handleTempVcInteraction: routes panel buttons/selects/modals, ownership claim/transfer, trust/block/kick, runDiscordMutation
├── ui.ts             # Components V2 cards: controlPanelCard, bitrateCard, memberActionCard, deleteConfirmCard
├── ui-admin.ts       # Components V2 admin cards: adminPanelCard, generatorManageCard, generatorRemoveCard, configPanelCard
├── admin.ts          # handleAdminInteraction: generator CRUD, category & module settings management
├── ids.ts            # TempVcIds builders, TempVcPrefixes constants, stripPrefix helper
├── modals.ts         # showTextModal helper for rename / user-limit / config modals
├── reply.ts          # showCard helper (update -> editReply -> reply fallback for Components V2)
└── access.ts         # canUseTempVcAdmin (guild owner, ManageGuild/Administrator bypass unless enforcePermits, or tempvc.admin permit)
```

---

## 2. Two-Tier Caching & Request Coalescing

### A. Channel Record Cache (`@lumi/db`)

- `packages/db/src/helpers/utility.ts` (`helpers.utility.tempvc.findChannel`) uses `createTieredRecordCache<CachedTempVcRecord>` from `packages/db/src/cache.ts`:
  - **L1 (in-memory LRU)**: bounded `Map` (`maxEntries: 5_000`), `positiveTtlMs: 60_000`, `negativeTtlMs: 30_000`.
  - **L2 (Redis)**: key prefix `lumi:tempvc:ch:<channelId>`.
  - **Negative caching**: non-managed regular voice channels are cached as `null` (`__null__` sentinel in Redis) for 30s so repeated `voiceStateUpdate` events do not hit PostgreSQL.
  - **Write-through**: `create`, `update`, `delete`, and `deleteByOwner` update or clear `tempVcCache` immediately after the Prisma operation.
  - **Singleflight**: concurrent `getOrLoad(channelId, loader)` calls for the same key share a single in-flight Promise.

### B. Guild Config L1 Cache (`config.ts`)

- `getTempVcConfigWithGenerators(services, guildId)` caches parsed `TempVcConfig` + a pre-built `generatorsByChannelId: ReadonlyMap<string, TempVcGenerator>` for **15 seconds** (`ConfigCacheTtlMs = 15_000`, `ConfigCacheMaxEntries = 2_000`).
- Provides **O(1)** generator lookup on hot `voiceStateUpdate` paths and avoids re-running `TempVcConfigSchema.parse(...)` on every event.
- `saveTempVcConfig` writes through to `setCachedConfig`; `onUnload` calls `clearConfigCache()`.

---

## 3. Lifecycle Guarantees

- **Mute / Deafen / Stream Early Exit (`voice.ts`)**: `handleVoiceStateChange` immediately returns if `oldState.channelId === newState.channelId`, avoiding config reads, DB/cache lookups, and lock acquisition on mute/deafen/video/stream toggles.
- **`channelDelete` Cleanup (`index.ts`)**: `onChannelDeleteListener` cancels any pending in-memory expiration timer (`cancelChannelExpiration`) and deletes the DB/cache record if a managed temp VC is deleted externally.
- **Exact Expiration Timers + 1m Cron Safety Net (`panel.ts`, `index.ts`)**:
  - When a channel becomes empty (or owner-leave deletion fails), `scheduleChannelExpiration` sets an exact `setTimeout` (`unref()`ed, capped at `MaxTimerDelayMs`) for `emptyTimeoutMs` and persists `expiresAt` in PostgreSQL.
  - Rejoining a managed channel cancels the timer (`cancelChannelExpiration`) and clears `expiresAt: null` under `tempvc:channel:<channelId>` lock.
  - `tempvc-sweep` (`*/1 * * * *`) runs `sweepExpiredTempChannels` as a safety net for restarts or missed timers, verifying `channel.members.size === 0` and `expiresAt <= now` under the per-channel lock before deleting.
- **`maxPerUser > 1` Support (`panel.ts`)**: `createTempVoiceChannelUnlocked` loads `listOwned(guildId, member.id)`, prunes any orphaned DB rows whose Discord channels no longer exist, and only redirects the member to an existing channel when `validOwned.length >= config.maxPerUser`.
- **Private Category Permission Inheritance & Placement (`panel.ts`)**: `guild.channels.create(...)` defaults `parent` to `generatorChannel?.parentId`, places new channels directly after the last generator in that category, supports single-pass `{user}` / `{number}` template replacement, and only adds an explicit overwrite for `member.id` (without overriding `@everyone`), so Discord inherits the parent category's permission overwrites.
- **Serialized Locks (`panel.ts`)**: Channel creation uses `tryWithLock` on `tempvc:create:<guildId>:<memberId>` (20s TTL), and record updates/deletions use `tempvc:channel:<channelId>`.

---

## 4. Components V2 UI (`ui.ts`, `ui-admin.ts`, `interactions.ts`)

- Built with `@lumi/ui` (`makeCard`, `makeWarningCard`, `formatStatusBadge`, `row`, `createActionButton`, `createStringSelectMenu`, `createUserSelectMenu`) — no `EmbedBuilder`.
- **Quick-action buttons** (Row 1 of `controlPanelCard`): Lock/Unlock, Hide/Unhide, Rename (modal), Limit (modal), and Claim (enabled/highlighted when `ownerPresent` is false).
- **More actions select menu** (Row 2 of `controlPanelCard`): Set Bitrate (`bitrateCard` with presets filtered by `guild.maximumBitrate`), Kick, Trust, Untrust, Block, Unblock, Transfer Ownership (`memberActionCard`), and Delete Channel (`deleteConfirmCard`).
- **Honest error reporting**: `runDiscordMutation` catches Discord API errors and surfaces `replyError(interaction, "Action Failed", ...)` instead of reporting false success; `deleteTempVoiceChannelUnlocked` aborts DB deletion if `channel.delete()` fails.
