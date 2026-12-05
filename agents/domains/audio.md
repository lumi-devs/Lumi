# Audio & Music Subsystem (`modules/community/audio`)

High-performance, distributed audio streaming engine built on Lavalink v4 and Discord Components v2 Container architecture.

---

## 1. Subsystem Architecture

```
[Discord Client]
       │ (Slash / Prefix: ,p)
       ▼
[Lumi v2 Bot Process]
       │
       ├── syntheticInteraction & prefix dispatch (silentIfModuleDisabled: false)
       ├── CommandSync (clears global commands to prevent duplicate slash items)
       ├── modules/community/audio/
       │     ├── commands.ts (21 slash & prefix commands)
       │     ├── ui.ts (Pure Discord Components v2 ContainerBuilder cards)
       │     ├── lyrics.ts (LRCLIB & Lavalink clean lyrics engine)
       │     ├── search.ts (Lavalink node search with ytmsearch: / URLs)
       │     ├── player.ts (GuildVoicePlayer decoupled voice manager)
       │     └── lavalink.ts (LavalinkManager node clustering & DAVE encryption)
       │
       ▼ (Discord Gateway Voice State Op 4)
[Lavalink v4 Java Server (127.0.0.1:2333)]
       │
       ├── dev.lavalink.youtube:youtube-plugin:1.18.2
       │     ├── Clients: WEB_REMIX, TVHTML5, TVHTML5_SIMPLY, IOS, WEB
       │     └── OAuth2 device authorization (google.com/device)
       ├── DSP Audio Filters (Equalizer, Timescale, 8D Rotation, Bassboost)
       └── Native JNI Opus Encoder + DAVE E2EE
       │
       ▼ (RTP Packets via UDP)
[Discord Voice Server]
```

---

## 2. Key Components & Responsibilities

### A. GuildVoicePlayer (`modules/community/audio/player.ts`)

- Decoupled from `@discordjs/voice`: zero in-process audio transcoding, zero FFmpeg subprocesses, and zero silence frame transmission on idle.
- Directly controls Lavalink `Player` instance per guild.
- Supports play, pause, resume, volume scaling (0–200%), DSP audio filters (bassboost, nightcore, 8D, vaporwave), stop, destroy, autoplay recommendation stream, and 24/7 channel locking.

### B. Discord Components v2 UI (`modules/community/audio/ui.ts`)

- Returns `CardReply` (`{ flags: MessageFlags.IsComponentsV2, components: [ContainerBuilder], allowedMentions: { parse: [] } }`).
- **No legacy embeds**: uses `ContainerBuilder` with `SectionBuilder`, `ThumbnailBuilder`, `TextDisplayBuilder`, and embedded `ActionRowBuilder` components.
- Interactive controls directly inside the container card:
  - Row 1: Resume/Pause, Skip, Stop, Loop (Off/Track/Queue)
  - Row 2: Shuffle, Save Track, Lyrics
  - Row 3: Similar Recommendations Select Menu

### C. Clean Lyrics Engine (`modules/community/audio/lyrics.ts`)

- Resolves synced and plain lyrics via LRCLIB and Lavalink without custom transliteration hacks or artificial shims.
- Formats lyrics inside a Discord Components v2 container (`createLyricsCard`).

### D. Lavalink Server & YouTube Streaming

- Runs in Podman container `lumi-lavalink` on port 2333.
- Plugin: `dev.lavalink.youtube:youtube-plugin:1.18.2`.
- Direct HTTP streams, radio streams, and authenticated YouTube streams play with native Opus encoding and DAVE encryption.
- YouTube OAuth2: To bypass datacenter IP rate-limits and bot challenges, go to `https://www.google.com/device` and enter the code logged during Lavalink boot.

---

## 3. Verification & Testing

- Typecheck: `bun run typecheck` (`tsc --noEmit`) passes with 0 errors.
- Unit tests: `bun test modules/community/audio/tests/` passes 16/16 tests.
- Deduplication: `CommandSync` automatically clears global commands on startup (`clearedCount: 53`) so slash commands never show up twice in Discord.
