# Audio & Music Subsystem (`modules/community/audio`)

High-performance, distributed audio streaming engine built on NodeLink / Lavalink v4 (`shoukaku`) and Discord Components v2 Container architecture.

---

## 1. Subsystem Architecture

```
[Discord Client]
       │ (Slash / Prefix: ,p)
       ▼
[Lumi v2 Bot Process]
       │
       ├── modules/community/audio/
       │     ├── commands.ts (slash & prefix commands)
       │     ├── ui.ts (@lumi/ui builder cards)
       │     ├── lyrics.ts (LRCLIB & NodeLink/Lavalink lyrics engine)
       │     ├── search.ts (Node search with ytmsearch: / URLs)
       │     ├── player.ts (GuildVoicePlayer decoupled voice manager)
       │     ├── server-manager.ts (Managed local NodeLink under Node.js 24+ or Lavalink)
       │     └── lavalink.ts (Shoukaku node management & auto-reconnect)
       │
       ▼ (Discord Gateway Voice State Op 4)
[NodeLink (Node.js 24+) / Lavalink v4 Server (127.0.0.1:2333)]
       │
       ├── NodeLink runs under Node.js 24+ (`--dns-result-order=ipv4first --experimental-strip-types`, `useBunServer: false`)
       │   (Bun lacks full Node.js UDP/worker_threads support required for stable voice RTP streaming)
       ├── DSP Audio Filters (Equalizer, Timescale, 8D Rotation, Bassboost)
       └── Native Opus Encoder + DAVE E2EE
       │
       ▼ (RTP Packets via UDP)
[Discord Voice Server]
```

---

## 2. Key Components & Responsibilities

### A. GuildVoicePlayer (`modules/community/audio/player.ts`)

- Decoupled from `@discordjs/voice`: zero in-process audio transcoding, zero FFmpeg subprocesses, and zero silence frame transmission on idle.
- Directly controls Shoukaku `Player` instance per guild.
- Supports play, pause, resume, volume scaling (0–200%), DSP audio filters (bassboost, nightcore, 8D, vaporwave), stop, destroy, autoplay recommendation stream, and 24/7 channel locking.

### B. Discord Components v2 UI (`modules/community/audio/ui.ts`)

- Every card is built with `@lumi/ui` (`makeCard`, `makeInfoCard`, `makeSuccessCard`, `makeWarningCard`, `makeEmptyCard`, `row`, `createActionButton`, `createStringSelectMenu`); the module has no local payload wrapper and constructs no `ContainerBuilder` itself.
- **No legacy embeds**: the library returns `CardReply` with `MessageFlags.IsComponentsV2` and `allowedMentions: { parse: [] }`.
- Artwork is passed as `thumbnailUrl` (album art, with `DefaultAlbumArtwork` as the fallback); no text is rendered into an image.

### C. Managed Audio Server (`modules/community/audio/server-manager.ts`)

- When `AUTO_START_LOCAL_AUDIO_SERVER=true`, `AudioServerManager` installs into `data/audio/` (`nodelink/` or `lavalink/`) and spawns the server before calling `connectAudioNodes()`.
- **NodeLink** (`AUDIO_ENGINE=nodelink`, default): cloned from `PerformanC/NodeLink` and launched via `node --dns-result-order=ipv4first --experimental-strip-types src/index.ts` with `useBunServer: false` in `config.ts`.
- **Shoukaku Reconnect (`lavalink.ts`)**: `disconnect` events schedule a background reconnect (`scheduleReconnect`, 15s) while the module is loaded so node restarts self-heal automatically.

### D. Search & Recommendations (`modules/community/audio/search.ts`)

- A bare query expands to `ytmsearch:`, `ytsearch:`, `spsearch:`, and `scsearch:` in order; explicit prefixes pass through untouched.
- YouTube playlist/album URLs return the full track list (bounded to 100 per resolve) and are enqueued as one playlist; searches still return a single track.
- Spotify/Apple Music/Deezer/Tidal URLs are classified by host and resolved through public oEmbed/OpenGraph metadata into a `ytmsearch:` lookup; no API keys and no fabricated tracks on failure.
- Resolved tracks are cached by id and URI (`resolvedLavalinkTracks`, 1000 entries) so playback never resolves the same query twice.
- `resolveTrackOnline` returns `null` when nothing matches; callers reply with a "No results" card instead of queueing an unplayable placeholder.
- Recommendations resolve a cached pool of up to 10 tracks, skip live streams, shorts, non-song uploads, and near-duplicate titles (Dice bigram similarity), then queue up to 5 that are not already queued or recently played. Autoplay reuses the same filters, the last 20 played titles, and prefetches the next pool before the current track ends.

### E. Playback Controls & Lifecycle (`player.ts`, `commands.ts`, `permissions.ts`)

- Volume is applied to the live Shoukaku player (`setGlobalVolume`), persisted per guild, and re-applied on restore; `/volume` and the transport buttons are the only entry points.
- `/seek` accepts seconds or `mm:ss`/`hh:mm:ss` and validates against track length; `/previous` replays the prior track.
- `/stop`, `/skip`, `/pause`, `/resume`, `/volume`, `/seek`, and `/previous` all pass through a single `canControlAudio` gate: guild managers always, `audio.control` permit holders when permits are enforced. There is no DJ role.
- A `stuck` event skips the track and retries once after node failover instead of leaving the player frozen; track-end handling is iterative, never recursive.
- Session restore puts the saved track back at its exact position, and runs on every node-ready, not just the first.
- An empty voice channel pauses playback and resumes when listeners return; the channel is destroyed after the configured auto-disconnect delay.
