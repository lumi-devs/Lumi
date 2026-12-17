import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it } from "vitest";
import {
  audioCommands,
  autoplayCommand,
  filterCommand,
  lyricsCommand,
  nowPlayingCommand,
  playCommand,
  queueCommand,
  savedCommand,
  skipCommand,
} from "../commands.js";
import { isLavalinkAvailable } from "../lavalink.js";
import { FilterPresets } from "../lib/filters.js";
import { AudioQueue } from "../lib/queue.js";
import type { AudioQueueStats } from "../lib/types.js";
import { fetchLyrics } from "../lyrics.js";
import { canControlAudio, validateVoiceAccess } from "../permissions.js";
import {
  buildSearchQueries,
  getAutoplayTrack,
  resolveQueryOnline,
  resolveTrack,
} from "../search.js";
import { getVoicePlayer } from "../service.js";
import {
  createLyricsCard,
  createNowPlayingCard,
  createPlaylistEnqueuedCard,
  createQueueCard,
  createTrackEnqueuedCard,
} from "../ui.js";

describe("Audio Track Resolver", () => {
  it("resolves YouTube and Spotify URLs cleanly", () => {
    const requester = { id: "123", tag: "User#0001" };
    const track = resolveTrack(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      requester,
    );
    expect(track.author).toBe("YouTube");
    expect(track.requesterId).toBe("123");
    expect(track.uri).toContain("youtube.com");
  });

  it("splits Artist - Title for natural text search queries", () => {
    const requester = { id: "123", tag: "User#0001" };
    const track = resolveTrack("Daft Punk - One More Time", requester);
    expect(track.author).toBe("Daft Punk");
    expect(track.title).toBe("One More Time");
  });
});

describe("Audio Permissions", () => {
  it("rejects members not connected to a voice channel", () => {
    const fakeMember = {
      voice: { channel: null },
      permissions: { has: () => false },
      roles: { cache: new Map() },
    };
    const result = validateVoiceAccess(fakeMember as never);
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("must be in a voice channel");
  });

  it("rejects members in a different voice channel than the bot", () => {
    const fakeMember = {
      voice: { channel: { id: "channel-1" } },
      permissions: { has: () => false },
      roles: { cache: new Map() },
    };
    const result = validateVoiceAccess(fakeMember as never, "channel-2");
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain("same voice channel");
  });

  it("grants control to administrators and permits control on unrestricted servers", async () => {
    const services = createMockModuleServices();
    const guildId = "123456789012345678";
    const adminMember = {
      id: "1",
      permissions: { has: () => true },
      roles: { cache: new Map() },
    };
    expect(
      await canControlAudio(adminMember as never, services, guildId),
    ).toBe(true);

    const regularMember = {
      id: "2",
      permissions: { has: () => false },
      roles: { cache: new Map() },
    };
    expect(
      await canControlAudio(regularMember as never, services, guildId),
    ).toBe(true);

    const strict = createMockModuleServices({
      permits: {
        explainPermit: async () => ({ allowed: false }),
      } as never,
    });
    await strict.config.set(guildId, "enforcePermits", true);
    expect(
      await canControlAudio(regularMember as never, strict, guildId),
    ).toBe(false);
  });
});

describe("Audio UI Cards", () => {
  it("renders now playing card with interactive buttons", () => {
    const stats: AudioQueueStats = {
      guildId: "guild-1",
      state: "playing",
      currentTrack: {
        id: "t1",
        title: "Starboy",
        author: "The Weeknd",
        durationMs: 230_000,
        uri: "https://example.com/starboy",
        requesterId: "123456",
        requesterTag: "Tester#0001",
      },
      positionMs: 60_000,
      volume: 80,
      loopMode: "off",
      queueLength: 2,
      totalDurationMs: 600_000,
      tracks: [],
    };

    const card = createNowPlayingCard(stats);
    expect(card.components.length).toBe(1);
    expect(card.flags).toBe(32768);
    expect(card.components[0]?.toJSON().type).toBe(17);
  });
  it("renders queue card with pagination", () => {
    const stats: AudioQueueStats = {
      guildId: "guild-1",
      state: "playing",
      currentTrack: null,
      positionMs: 0,
      volume: 100,
      loopMode: "off",
      queueLength: 1,
      totalDurationMs: 180_000,
      tracks: [
        {
          id: "t1",
          title: "Track 1",
          author: "Artist 1",
          durationMs: 180_000,
          uri: "https://example.com/1",
          requesterId: "123",
          requesterTag: "Test",
        },
      ],
    };

    const card = createQueueCard(stats, 1);
    expect(card.components.length).toBeGreaterThan(0);
  });

  it("renders track enqueued and playlist enqueued cards", () => {
    const track = resolveTrack("https://www.youtube.com/watch?v=sample", {
      id: "u1",
      tag: "User#1",
    });
    const singleCard = createTrackEnqueuedCard(track, 1, 1);
    expect(singleCard.components.length).toBeGreaterThan(0);

    const playlistTracks = [track, track];
    const playlistCard = createPlaylistEnqueuedCard(playlistTracks, 2);
    expect(playlistCard.components.length).toBe(1);
    expect(playlistCard.flags).toBe(32768);
    expect(playlistCard.components[0]?.toJSON().type).toBe(17);
  });
});

describe("Audio Commands", () => {
  it("registers expected aliases for play, skip, and nowplaying", () => {
    expect(playCommand.aliases).toContain("p");
    expect(skipCommand.aliases).toContain("s");
    expect(skipCommand.aliases).toContain("next");
    expect(nowPlayingCommand.aliases).toContain("np");
    expect(audioCommands.length).toBeGreaterThan(0);
  });
  it("initializes GuildVoicePlayer with pause, resume, and stop controls", () => {
    const player = getVoicePlayer("123456789");
    expect(player).toBeDefined();
    expect(player.guildId).toBe("123456789");
    expect(typeof player.pause).toBe("function");
    expect(typeof player.resume).toBe("function");
    expect(typeof player.stop).toBe("function");
    expect(typeof isLavalinkAvailable).toBe("function");
  });

  it("returns no tracks when no audio node can resolve a query", async () => {
    const resolved = await resolveQueryOnline("Nonexistent Offline Sample", {
      id: "123",
      tag: "User#0001",
    });
    expect(resolved.tracks).toEqual([]);
  });

  it("renders pure Discord Components v2 Container cards", () => {
    const stats: AudioQueueStats = {
      guildId: "g1",
      state: "playing",
      currentTrack: {
        id: "t1",
        title: "Jeena Jeena",
        author: "Sachin-Jigar",
        durationMs: 228000,
        uri: "https://www.youtube.com/watch?v=zFdi834FiZ4",
        requesterId: "123",
        requesterTag: "User",
      },
      positionMs: 15000,
      volume: 100,
      loopMode: "off",
      queueLength: 0,
      totalDurationMs: 228000,
      tracks: [],
    };

    const nowPlaying = createNowPlayingCard(stats);
    expect(nowPlaying.flags).toBe(32768);
    expect(nowPlaying.components[0]?.toJSON().type).toBe(17);

    const track = stats.currentTrack!;
    const added = createTrackEnqueuedCard(track, 1, 1);
    expect(added.flags).toBe(32768);
    expect(added.components[0]?.toJSON().type).toBe(17);

    const lyricsCard = createLyricsCard(
      "Jeena Jeena",
      "Sachin-Jigar",
      "Dehleez pe mere dil ki...",
    );
    expect(lyricsCard.flags).toBe(32768);
    expect(lyricsCard.components[0]?.toJSON().type).toBe(17);
  });

  it("registers advanced music commands and grouped queue/saved subcommands", () => {
    expect(filterCommand.data.name).toBe("filter");
    expect(autoplayCommand.data.name).toBe("autoplay");
    expect(queueCommand.data.name).toBe("queue");
    expect(savedCommand.data.name).toBe("saved");
    expect(lyricsCommand.data.name).toBe("lyrics");

    const queueJson = queueCommand.data.toJSON();
    expect(queueJson.options?.map((opt) => opt.name)).toEqual([
      "view",
      "clear",
      "skipto",
      "move",
      "remove",
    ]);

    const savedJson = savedCommand.data.toJSON();
    expect(savedJson.options?.map((opt) => opt.name)).toEqual([
      "list",
      "save",
      "history",
    ]);

    expect(audioCommands.length).toBe(17);
  });

  it("fetches lyrics via lrclib clean resolver", async () => {
    const result = await fetchLyrics("Jeena Jeena", "Sachin-Jigar");
    if (result) {
      expect(result.lyrics).toBeDefined();
      expect(typeof result.lyrics).toBe("string");
    }
  });

  it("defines comprehensive DSP audio filter presets", () => {
    expect(FilterPresets.bassboostLow).toBeDefined();
    expect(FilterPresets.bassboostMedium).toBeDefined();
    expect(FilterPresets.bassboostHigh).toBeDefined();
    expect(FilterPresets.nightcore.timescale?.speed).toBe(1.25);
    expect(FilterPresets.vaporwave.timescale?.speed).toBe(0.85);
    expect(FilterPresets.eightD.rotation?.rotationHz).toBe(0.2);
  });

  it("supports autoplay recommendation engine", async () => {
    const track = {
      id: "t1",
      title: "Jeena Jeena",
      author: "Sachin-Jigar",
      durationMs: 228000,
      uri: "https://www.youtube.com/watch?v=zFdi834FiZ4",
      requesterId: "123",
      requesterTag: "User",
    };
    const recommended = await getAutoplayTrack(track);
    if (recommended) {
      expect(recommended.title).toBeDefined();
      expect(recommended.uri).toBeDefined();
    }
  });
  it("lays out eight transport buttons in two rows and keeps autoplay in the menu", () => {
    const stats: AudioQueueStats = {
      guildId: "g-auto",
      state: "playing",
      currentTrack: {
        id: "t1",
        title: "Test Song",
        author: "Test Artist",
        durationMs: 180000,
        uri: "https://example.com/song",
        requesterId: "u1",
        requesterTag: "User#1",
      },
      positionMs: 10000,
      volume: 100,
      loopMode: "off",
      queueLength: 0,
      totalDurationMs: 180000,
      tracks: [],
    };

    const cardOff = createNowPlayingCard(stats, false);
    const cardOn = createNowPlayingCard(stats, true);
    const jsonOff = JSON.stringify(cardOff);
    const jsonOn = JSON.stringify(cardOn);

    expect(jsonOff).not.toContain('"custom_id":"audio:autoplay"');
    expect(jsonOff).toContain('"value":"autoplay"');
    expect(jsonOff).toContain("Autoplay: OFF");
    expect(jsonOn).toContain("Autoplay: ON");

    const audioRows = (card: typeof cardOff) =>
      (card.components[0]!.toJSON() as { components: Array<{ type: number; components?: Array<{ type?: number; custom_id?: string; disabled?: boolean }> }> })
        .components.filter(
          (component) =>
            component.type === 1 &&
            (component.components ?? []).length > 0 &&
            (component.components ?? []).every(
              (button) => button.type === 2,
            ) &&
            (component.components ?? []).some((button) =>
              button.custom_id?.startsWith("audio:"),
            ),
        );

    const rows = audioRows(cardOff);
    expect(rows.map((rowEntry) => rowEntry.components?.length)).toEqual([4, 4]);
    const skip = (card: typeof cardOff) =>
      audioRows(card)
        .flatMap((rowEntry) => rowEntry.components ?? [])
        .find((button) => button.custom_id === "audio:skip");

    expect(skip(cardOff)?.disabled).toBe(true);
    expect(skip(cardOn)?.disabled).toBe(false);
  });

  it("builds source-prefixed searches without breaking colon queries", () => {
    expect(buildSearchQueries("Naruto: Blue Bird")).toEqual([
      "ytmsearch:Naruto: Blue Bird",
      "ytsearch:Naruto: Blue Bird",
      "spsearch:Naruto: Blue Bird",
      "scsearch:Naruto: Blue Bird",
    ]);
    expect(buildSearchQueries("ytsearch:blue bird")).toEqual([
      "ytsearch:blue bird",
    ]);
    expect(buildSearchQueries("https://youtu.be/abc")).toEqual([
      "https://youtu.be/abc",
    ]);
  });

  it("preserves enqueued autoplay track as currentTrack on empty queue", () => {
    const queue = new AudioQueue("guild-test-auto");
    expect(queue.state).toBe("idle");
    expect(queue.currentTrack).toBeNull();

    const recommendedTrack = {
      id: "rec_1",
      title: "Recommended Song",
      author: "Recommended Artist",
      durationMs: 200000,
      uri: "https://example.com/rec",
      requesterId: "autoplay",
      requesterTag: "AutoPlay 🤖",
    };

    queue.enqueue(recommendedTrack);
    const trackToPlay = queue.currentTrack ?? queue.next();

    expect(trackToPlay).not.toBeNull();
    expect(trackToPlay?.title).toBe("Recommended Song");
    expect(queue.state).toBe("playing");
  });
});
