# pkg-audio-clustering — Music subsystem & the clustering/authored-sharding split

Scope: `packages/audio/src/*`, `packages/clustering/src/*`, `modules/community/audio/*`, `src/cluster.ts`, `src/index.ts`, `src/core/gateway.ts`, `packages/db/src/helpers/audio.ts`, `agents/domains/audio.md` | Files: 31 | LOC: 6,241 (`packages/audio` 1116, `packages/clustering` 973, audio module 4,195, `src/cluster.ts` 330)

## Summary (max 6 bullets)

- **`@lumi/audio` has exactly one real consumer** (the audio module, 12 imports) and 3 dead exports; core imports it only for an env flag. Fold into the module, delete the package.
- **`@lumi/clustering` is used, but only from `src/`** (6 importers, 0 outside). `src/cluster.ts` is a 330-LOC hand-rolled `ShardingManager` with no broadcast/eval, and it ignores `session_start_limit.remaining`. Delete the orchestrator, keep 3 files (cache policy, registry, IPC) as `src/core/cluster/`.
- **Volume is a phantom control**: `queue.setVolume()` never reaches `player.setGlobalVolume()`. Dashboard RPC volume, session restore volume, and all volume displays are cosmetic today.
- **Three stacked enable gates** (`LUMI_MUSIC_ENABLED` env, `isMusicEnabled()` re-check, `GuildModule`) violate the single-source-of-truth invariant and make the module silently no-op.
- **Lifecycle leaks**: `onUnload` destroys Lavalink but leaves `voicePlayers`, `disconnectTimers` and progress timers alive; `clearAllVoicePlayers`/`destroyVoicePlayer` are dead exports.
- Zero `EmbedBuilder`/`embeds:` in the slice — but one command (`/save`) still replies with raw `content:`.

## Findings

### F1 — Apply queue volume to the Shoukaku player (volume is currently cosmetic)
- Severity: high
- Category: bug
- Where: `packages/audio/src/queue.ts:128`; `modules/community/audio/rpc.ts:157-160`; `modules/community/audio/player.ts:371-376`; `modules/community/audio/ui.ts:185-200`
- Problem: `AudioQueue.setVolume` only mutates an in-memory number. `player.setGlobalVolume()` (available: `node_modules/shoukaku/dist/index.d.ts:859`) is never called anywhere in the repo, and `applyPlayerFilter` only sets DSP fields. Dashboard `/audio/control {action:"volume"}` and session restore (`player.ts:506`) therefore change a displayed number while audio stays at 100%. There is also no `/volume` command and no volume control in any card, so `AudioConfig.defaultVolume` is unreachable.
- Fix: add `GuildVoicePlayer.setVolume(v)` that calls `queue.setVolume(v)` then `getShoukakuPlayer(guildId)?.setGlobalVolume(v)`, call it after every connect/`playTrack` and on session restore; route the RPC volume case through it; add `/volume` (with the existing `canControlAudio` gate) and a volume row on the now-playing card. Delete the `setVolume`-only path.
- Effort: M
- Confidence: high
- Dedupe-key: audio-volume-never-applied

### F2 — Scope persisted sessions per guild and stop racing the single global key
- Severity: high
- Category: bug
- Where: `modules/community/audio/player.ts:18-19`, `player.ts:310-346`, `player.ts:478-529`
- Problem: every guild's session lives in one `data.global()` key `"activeSessions"`, mutated with a read-modify-write (`get` → mutate → `set`) and no lock. Two guilds saving concurrently lose one another's session; a single active guild refreshes the TTL of the whole blob so stale guilds never expire (unbounded growth); `restoreAudioSessions` rewrites the same key at boot, racing any live save. Errors are swallowed (`catch {}`), so a broken restore is invisible.
- Fix: use `services.data.custom("audio", guildId)` (or `guild(guildId)`) with one key per guild (`session`), wrap writes in `withLock`/`withTryKeyLock` from `@lumi/module-kit`, keep the TTL per-guild, and log restore failures once at `warn`. Delete the shared record and both cast-heavy `SessionDataServices` duck types (`player.ts:33-45`).
- Effort: M
- Confidence: high
- Dedupe-key: audio-session-global-key-race

### F3 — Tear down players and timers in `onUnload`
- Severity: high
- Category: bug
- Where: `modules/community/audio/index.ts:92-99`; `modules/community/audio/player.ts:450-476`; `modules/community/audio/listeners.ts:9`
- Problem: `onUnload` calls `destroyLavalink()` but never `clearAllVoicePlayers()` or clears `disconnectTimers`. Module reload (owner reload is a supported path) leaves `GuildVoicePlayer` instances holding progress-update timers that call `msg.edit` every 15 s against a null Shoukaku, plus a `getQueueFn` closure that pins the *old* `services`/`client` object for the process lifetime. `destroyVoicePlayer` and `clearAllVoicePlayers` are exported but have **zero callers**.
- Fix: in `onUnload`, `clearAllVoicePlayers()`, clear every `disconnectTimers` entry, and clear `resolvedLavalinkTracks`/`recCache`/`trackCache` in `search.ts`. Make `getVoicePlayer` resolve services lazily (`() => loader.currentServices`) rather than capturing the first caller's object.
- Effort: S
- Confidence: high
- Dedupe-key: audio-unload-player-leak

### F4 — Delete the second idle-disconnect timer in `player.ts`
- Severity: high
- Category: bug
- Where: `modules/community/audio/player.ts:433-447`, `player.ts:378-385`, `player.ts:416-431`; `modules/community/audio/listeners.ts:64-96`; `modules/community/audio/manifest.json:45`
- Problem: two independent leave-on-empty implementations exist. `listeners.ts` honours `autoDisconnectDelaySec` (default 180 s) and only fires when no human is in the bot's channel; `player.ts` schedules a hardcoded 60 s timer from `stop()`/end-of-queue that only checks `queue.currentTrack` (which `stop()` just cleared), so it destroys the player 60 s after `/stop` even if 20 users are still sitting in the channel. The config field is effectively dead, and the two timers can fire in either order.
- Fix: delete `scheduleDisconnect`/`cancelDisconnect`/`disconnectTimer` from `player.ts` and all call sites (`stop`, `handleTrackEnd`, `tryAutoplay`, `connect`, `playTrack`). Single owner = `voiceStateListener`, which already re-reads config and re-checks listeners at fire time.
- Effort: S
- Confidence: high
- Dedupe-key: audio-dual-disconnect-timers

### F5 — Re-attach player listeners per Player instance, not per guild wrapper
- Severity: medium
- Category: bug
- Where: `modules/community/audio/player.ts:228-246`, `player.ts:114-141`, `player.ts:292-298`
- Problem: `listenersAttached` is a boolean on the guild wrapper, so after a Lavalink node failover (`moveOnDisconnect: true`, `lavalink.ts:63`) the replacement `Player` gets no `end`/`exception` handlers unless a `closed` event happened to fire first — playback then stops advancing forever. Additionally `playTrack`'s fallback joins with hardcoded `shardId: 0` (`player.ts:297`), which is wrong for any guild not on shard 0 in a clustered deployment.
- Fix: key listener attachment on the `Player` object (`WeakSet<Player>` or store `attachedPlayer`), re-attach in `ensurePlayer` and on node `ready`; pass `channel.guild.shardId` in the `playTrack` fallback (store the shard id alongside `activeChannelId` in `connect`).
- Effort: S
- Confidence: medium
- Dedupe-key: audio-player-listener-failover

### F6 — Delete `@lumi/audio` and move its files into the module
- Severity: medium
- Category: bloat
- Where: `packages/audio/src/index.ts:1-28`; `modules/community/audio/{service,player,search,ui,commands,interactions,lavalink,listeners,index,server-manager,rpc}.ts`; `apps/dashboard/src/lib/server/rpc.ts:1`; `src/index.ts:2`
- Problem: 1,116 LOC, one private consumer. Import count is 16 total: 12 inside `modules/community/audio`, 1 dashboard **type-only** (`AudioQueueStats`), 1 in core (`isMusicEnabled`), 3 test files. Dead exports with no non-test callers: `scaleLogarithmicVolume` (`dsp.ts:32`), `renderProgressBar` (`format.ts:24` — the module hand-rolls `createProgressBar` at `ui.ts:38` instead), `AudioManager.hasQueue`/`getAllStats`/`clear` (`manager.ts:28-56`). The package also forces `tsconfig.json` path mapping and a workspace dep for a single-domain queue class.
- Fix: move `queue.ts`, `filters.ts`, `format.ts`, `types.ts`, `dsp.ts`, `manager.ts` to `modules/community/audio/lib/`; move `resolveAudioEnv` to `modules/community/audio/env.ts`; delete `packages/audio`, its `tsconfig` path, and the dashboard import (re-declare `AudioQueueStats` in the dashboard or share via `modules/community/audio/lib/types.ts`). Delete `scaleLogarithmicVolume` and `renderProgressBar` outright.
- Effort: M
- Confidence: high
- Dedupe-key: delete-package-audio

### F7 — Remove the `LUMI_MUSIC_ENABLED` gate; `GuildModule` is the only switch
- Severity: high
- Category: coherence
- Where: `modules/community/audio/index.ts:34-39`; `modules/community/audio/listeners.ts:1`, `listeners.ts:36`; `packages/audio/src/env.ts:39-44`; `src/index.ts:2`
- Problem: enablement is decided in three places: a process-wide env flag (`onLoad` returns `[]` — module loads, shows as *enabled* in `GuildModule` and the dashboard, then does nothing), a second `isMusicEnabled()` check inside the voice-state listener, and `GuildModule`. That is exactly the dual-track enablement INVARIANT 1 forbids, and it produces a module that appears enabled but is inert with no user-facing explanation.
- Fix: delete `enabled`/`isMusicEnabled` from `env.ts` and both call sites; keep only audio-server config in env (`AUDIO_ENGINE`, `LAVALINK_*`, `AUDIO_NODES`, `AUTO_START_LOCAL_AUDIO_SERVER`, `NODELINK_CLUSTER`). If a kill switch is still wanted, gate it in `GuildModule` sync (auto-disable the module row) so the UI tells the truth. This also removes core's only dependency on the audio package.
- Effort: S
- Confidence: high
- Dedupe-key: audio-env-dual-enablement

### F8 — Delete `src/cluster.ts`; fold the clustering package into `src/core/`
- Severity: high
- Category: bloat
- Where: `src/cluster.ts:1-330`; `package.json:32,34`; `packages/clustering/src/shards.ts:49-128`; `src/index.ts:53-90`
- Problem: `@lumi/clustering` has 6 importers, **all in `src/`** — it is core runtime, not a library. `src/cluster.ts("DeviousOrchestrator")` reimplements `discord.js` `ShardingManager`: spawn, identify-concurrency pacing, respawn/backoff, graceful shutdown. It adds nothing ShardingManager lacks (no `broadcastEval`/`shard.respawn`; cross-process comms go through Redis `ClusterIpc` instead), duplicates `getClusterForShard` inline (`cluster.ts:159`), ignores `session_start_limit.remaining` so it will happily burn the daily identify budget, and `rollingRestart` waits a fixed 10 s per cluster instead of the actual exit while the crash handler concurrently respawns. `shards.ts` exports `getShardForGuild`/`getClusterForShard`/`getClusterForGuild` whose only callers are the package's own tests.
- Fix: delete `src/cluster.ts`, `packages/clustering/src/shards.ts` cluster math, both `cluster` scripts (`package.json:32,34`), and `src/core/gateway.ts`'s indirection; replace with a ~40-line `src/shard.ts` using `ShardingManager` (or document "N replicas with `SHARDS=…`, which `src/index.ts:63-67` already supports"). Move `cachePolicy.ts`, `registry.ts`, `ipc.ts` to `src/core/cluster/{clientOptions,registry,ipc}.ts` and delete `packages/clustering`. Keep `getProductionClientOptions` — it is the only genuinely valuable piece (lean cache limits + sweepers).
- Effort: M
- Confidence: high
- Dedupe-key: delete-authored-cluster-orchestrator

### F9 — Pin and sandbox the auto-managed audio server
- Severity: high
- Category: security
- Where: `modules/community/audio/server-manager.ts:18-19`, `server-manager.ts:101-141`, `server-manager.ts:174-196`
- Problem: with `AUTO_START_LOCAL_AUDIO_SERVER=true` the bot `git clone --depth 1` of `github.com/PerformanC/NodeLink.git` at HEAD, runs `bun install --production --ignore-scripts` inside it (no lockfile pin, no integrity check), regex-patches `config.default.ts`, then executes `node --experimental-strip-types src/index.ts` with the bot's full inherited environment — i.e. `BOT_TOKEN`, `DATABASE_URL`, `REDIS_URL`, `RPC_INTERNAL_TOKEN` are readable by third-party code. The Lavalink path downloads `releases/latest/download/Lavalink.jar` and executes it with no checksum. `stdio: "ignore"` hides crash output, so a compromised or broken server is silent.
- Fix: pin the NodeLink commit SHA (and Lavalink release tag + SHA-256) in `constants.ts`, verify the digest before spawn, pass a scrubbed `env` (`{ PATH, HOME, TMPDIR, NODE_OPTIONS }` + only audio vars), and pipe stdout/stderr to the module logger instead of `ignore`. State in `manifest.json`/docs that this mode executes third-party code.
- Effort: M
- Confidence: high
- Dedupe-key: audio-server-unpinned-rce

### F10 — Declare command guards (guildOnly, botPermissions, cooldown) on all 19 audio commands
- Severity: medium
- Category: bug
- Where: `modules/community/audio/commands.ts:1015-1035`; `commands.ts:103-198` (play); `packages/module-kit/src/types.ts:169-193`
- Problem: not one of the 19 commands declares `guildOnly`, `botPermissions`, `requiredPermit`, or `cooldownSeconds`. Consequences: `/play` performs an outbound resolve (Lavalink + possible LRCLIB/JioSaavn fetch) on every invocation by any member with no rate limit (Lavalink/CPU + third-party API amplification); commands used in DMs hit `requireGuildId` → `return` with **no reply at all**; and a missing Connect/Speak permission surfaces as a generic Shoukaku exception instead of a pre-flight refusal.
- Fix: set `guildOnly: true` on all commands; `botPermissions: [Connect, Speak]` (plus `ManageChannels` where bitrate boost applies) on `play`/`save`-`play`; `cooldownSeconds: 3` on `play`, `10` on `lyrics`; `requiredPermit` for `filter`/`autoplay`/`clearqueue`. Reply with an error card instead of returning silently when `guildOnly` cannot be satisfied.
- Effort: S
- Confidence: high
- Dedupe-key: audio-commands-no-guards

### F11 — Either wire history recording or delete `/history`
- Severity: medium
- Category: bloat
- Where: `packages/db/src/helpers/audio.ts:104-109`; `modules/community/audio/commands.ts:919-953`
- Problem: `recordHistory` has zero call sites repo-wide, so `AudioHistory` rows are never written and `/history` always renders the empty state — a shipped command that can never return data. The table, helper, cache tier and command exist purely for nothing.
- Fix: prefer deletion: drop `/history`, `getHistory`/`recordHistory`, the `AudioHistory` model and a migration. If the feature is wanted, call `recordHistory` from `GuildVoicePlayer.playTrack` (not from the command) and test that a played track appears.
- Effort: S (delete) / M (implement)
- Confidence: high
- Dedupe-key: audio-history-never-recorded

### F12 — Replace the raw `content:` reply in `/save`
- Severity: low
- Category: ui
- Where: `modules/community/audio/commands.ts:812-816`
- Problem: the only non-card reply in the module — `interaction.reply({ content: "❤️ Saved …", ephemeral: true })` — bypasses Components V2 while every neighbouring command uses `makeSuccessCard`. `commands.ts:970` also uses the deprecated `deferReply({ ephemeral: true })`.
- Fix: `interaction.reply(ephemeralCard(makeSuccessCard("Saved", ...)))`; replace the deprecated deferral with `interaction.deferReply({ flags: MessageFlags.Ephemeral })`. Add a biome/CI grep guard for `content:` in `interaction.reply` under `modules/`.
- Effort: S
- Confidence: high
- Dedupe-key: audio-raw-content-reply

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `packages/audio/` (whole package, 1116 LOC) | one consumer; 3 dead exports; core only needs an env flag | low — mechanical move into `modules/community/audio/lib/` |
| `src/cluster.ts` (330 LOC) + `cluster`/`dev:cluster` scripts | hand-rolled `ShardingManager`, no broadcast/eval, ignores identify budget, races on rolling restart | low — `SHARDS=` replica mode already works (`src/index.ts:63`) |
| `packages/clustering/` (fold 3 files into `src/core/cluster/`) | all 6 importers are in `src/`; package boundary is fictional | low |
| `packages/clustering/src/shards.ts:6-47,57-79` (`getShardForGuild`, `getClusterForShard`, `getClusterForGuild`) | only callers are the package's own tests | low |
| `packages/audio/src/dsp.ts:32` `scaleLogarithmicVolume`, `packages/audio/src/format.ts:24` `renderProgressBar` | zero non-test callers; `ui.ts:38` has its own progress bar | low |
| `packages/audio/src/manager.ts:28-56` `hasQueue`/`getAllStats`/`clear` | unused | low |
| `modules/community/audio/player.ts:433-447` + `disconnectTimer` field | duplicate of `listeners.ts` timer, wrong delay | low |
| `modules/community/audio/player.ts:464-476` `destroyVoicePlayer`/`clearAllVoicePlayers` | dead exports — *use* `clearAllVoicePlayers` in `onUnload` first (F3) | none |
| `/history` command + `AudioHistory` model + `getHistory`/`recordHistory` | feature can never return data | low-medium (schema migration) |
| `modules/community/audio/{skip,queue}-adjacent` commands: `skipto`, `move`, `remove`, `shuffle`, `clearqueue` | all five are fully covered by queue-card buttons/selects; 340 LOC of command surface for operations users do in one click (keep `pause`/`resume` merged into one toggle) | medium — prefix-command users lose shortcuts |
| `modules/community/audio/service.ts:11-26` `getAudioHelper` duck-typing | `ModuleServices.helpers` is a required field (`types.ts:131`); the probe is dead defensive code | none |
| `.lumi-audio/` (217 MB, 197 MB `node_modules`) | stale NodeLink checkout from an older `dataDir` default; nothing references it but `.gitignore:11`; its `*.test.ts` files get picked up by a `.lumi` symlink and fail the suite | none — `rm -rf` |

## Do-not-touch

- `modules/community/audio/ui.ts` hand-building `ContainerBuilder`/`SectionBuilder`/`ThumbnailBuilder` — this **is** Components V2; `@lumi/ui`'s `makeCard` cannot express the thumbnail + action-row + progress layout. Do not "wrap" it into `makeCard`; at most move `wrapContainer` (`ui.ts:29-36`) into `@lumi/ui` as a shared `containerCard()` helper.
- `packages/clustering/src/cachePolicy.ts` (`getProductionClientOptions`) — intentional lean-memory profile (presence off, 10-member/20-message cache caps, sweepers). Keep verbatim when folding it into core.
- Shoukaku/Lavalink rather than `@discordjs/voice` — deliberate: no in-process transcoding, no FFmpeg. Don't propose a rewrite.
- `player.ts:254-285` multi-prefix resolve fallback (`ytmsearch:` → `ytsearch:` → `scsearch:`) — looks like a silent fallback, but it is the only way to survive a dead source plugin; each step is logged/implicitly typed and bounded at 3 attempts.
- `AudioServerManager.configureNodeLink` regex-patching of NodeLink's `config.ts` — ugly, but the alternative is vendoring the whole server. Keep; just pin the commit (F9).

## Long tail

- `packages/clustering/src/registry.ts:99` `redis.keys(prefix*)` on the command path — `SCAN` or a Redis set of cluster ids.
- `packages/clustering/src/registry.ts:148-158` `startHeartbeat` publishes every 15 s even when nothing changed; `unregister` is never called on shutdown (`src/index.ts` has no `SIGTERM` hook for it), leaving stale keys to expire by TTL — acceptable but the 30 s TTL vs 15 s heartbeat gives a 15 s false-negative window on `totalGuilds`.
- `packages/audio/src/queue.ts:232-240` `remove(number | number[])` is 0-based while every card/command shows 1-based positions; callers rely on RPC passing 0-based — document or rename to `removeAt`.
- `modules/community/audio/search.ts:52` `https://saavn.sumit.co` unofficial JioSaavn proxy is used unconditionally for `saavn:`/jiosaavn URLs and its `downloadUrl` becomes the playback `uri`; make it a config-gated source with a host allowlist.
- `modules/community/audio/lyrics.ts:106` no in-flight de-duplication: N simultaneous `/lyrics` for the same song = N LRCLIB requests (cache only helps after the first completes).
- `modules/community/audio/commands.ts:186-198` follows up with the bitrate-boost prompt on *every* `/play` while the channel is <96 kbps — nagging; remember the dismissal per channel.
- `modules/community/audio/config.ts:8,10` `defaultLoopMode` and `activeFilter` are read but never applied to a new queue/player (dead config), and `AudioConfig.activeFilter` is never written.
- `modules/community/audio/rpc.ts:122-131` dashboard `play` only enqueues — it never resolves through `GuildVoicePlayer.playTrack` or joins voice, so the dashboard's play button produces state that never sounds.
- `modules/community/audio/index.ts:41-52` `shoukaku.once("ready", …)` for session restore fires only on the first node ready; a restore after a mid-life full reconnect never runs.
- `vitest.config.ts:12-19` `exclude` misses `.lumi` / `.lumi-audio`: a symlinked `.lumi` checkout collects third-party NodeLink tests (visible as the `failed` entries under `.lumi/.lumi-audio/nodelink/**`), so CI noise hides real failures.
- Tests are shallow: `modules/community/audio/tests/audio-module.test.ts` asserts aliases and card shapes only. Missing: player lifecycle on node failover (F5), session save/restore race (F2), `onUnload` teardown (F3), volume→`setGlobalVolume` (F1), disconnect-timer honouring `autoDisconnectDelaySec` (F4), and any test for `src/cluster.ts` (0% covered).
