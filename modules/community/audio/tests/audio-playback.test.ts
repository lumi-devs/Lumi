import { createMockModuleServices } from "@lumi/module-kit/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

const audio = vi.hoisted(() => {
  interface FakeCalls {
    volume: number[];
    paused: boolean[];
    seek: number[];
    played: string[];
    stopped: number;
  }
  interface FakePlayer {
    guildId: string;
    track: string | null;
    position: number;
    paused: boolean;
    volume: number;
    calls: FakeCalls;
    handlers: Map<string, Array<(...args: unknown[]) => void>>;
    on(event: string, handler: (...args: unknown[]) => void): FakePlayer;
    emit(event: string, ...args: unknown[]): void;
    playTrack(options: { track: { encoded: string } }): Promise<void>;
    stopTrack(): Promise<void>;
    setPaused(paused: boolean): Promise<void>;
    seekTo(position: number): Promise<void>;
    setGlobalVolume(volume: number): Promise<void>;
    move(): Promise<boolean>;
    node: { rest: { resolve(query: string): Promise<unknown> } };
  }

  const tracks = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      encoded: `enc-${index + 1}`,
      info: {
        sourceName: "youtube",
        identifier: `id-${index + 1}`,
        title: `Song ${index + 1}`,
        author: "Artist",
        length: 180_000,
        uri: `https://youtube.com/watch?v=${index + 1}`,
        isStream: false,
      },
    }));

  const players = new Map<string, FakePlayer>();
  const connections = new Map<string, { channelId: string }>();
  const queries: string[] = [];
  const leaveCalls: string[] = [];
  const state = { available: true };

  async function resolve(query: string): Promise<unknown> {
    queries.push(query);
    if (query.includes("playlist")) {
      return {
        loadType: "playlist",
        data: { playlistInfo: { name: "Test Mix" }, tracks: tracks(3) },
      };
    }
    if (query.startsWith("https://open.spotify.com")) {
      return { loadType: "empty", data: {} };
    }
    return {
      loadType: "track",
      data: { encoded: `enc:${query}`, info: tracks(1)[0]!.info },
    };
  }

  function createPlayer(guildId: string): FakePlayer {
    const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    const calls: FakeCalls = {
      volume: [],
      paused: [],
      seek: [],
      played: [],
      stopped: 0,
    };
    const player: FakePlayer = {
      guildId,
      track: null,
      position: 0,
      paused: false,
      volume: 100,
      calls,
      handlers,
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
        return player;
      },
      emit(event, ...args) {
        for (const handler of handlers.get(event) ?? []) handler(...args);
      },
      async playTrack(options) {
        player.track = options.track.encoded;
        player.position = 0;
        calls.played.push(options.track.encoded);
      },
      async stopTrack() {
        player.track = null;
        calls.stopped += 1;
      },
      async setPaused(paused) {
        player.paused = paused;
        calls.paused.push(paused);
      },
      async seekTo(position) {
        player.position = position;
        calls.seek.push(position);
      },
      async setGlobalVolume(volume) {
        player.volume = volume;
        calls.volume.push(volume);
      },
      async move() {
        return false;
      },
      node: {
        rest: {
          resolve,
        },
      },
    };
    return player;
  }

  const shoukaku = {
    connections,
    players,
    async joinVoiceChannel(options: { guildId: string; channelId: string }) {
      connections.set(options.guildId, { channelId: options.channelId });
      let player = players.get(options.guildId);
      if (!player) {
        player = createPlayer(options.guildId);
        players.set(options.guildId, player);
      }
      return player;
    },
    async leaveVoiceChannel(guildId: string) {
      leaveCalls.push(guildId);
      connections.delete(guildId);
      players.delete(guildId);
    },
  };

  return {
    players,
    connections,
    queries,
    leaveCalls,
    state,
    shoukaku,
    resolve,
    reset() {
      players.clear();
      connections.clear();
      queries.length = 0;
      leaveCalls.length = 0;
      state.available = true;
    },
  };
});

vi.mock("../lavalink.js", () => ({
  getShoukaku: () => audio.shoukaku,
  getShoukakuPlayer: (guildId: string) => audio.players.get(guildId) ?? null,
  getShoukakuNode: () => ({ rest: { resolve: audio.resolve } }),
  isLavalinkAvailable: () => audio.state.available,
  applyPlayerFilter: async () => undefined,
}));

import { parseSeekPosition } from "../lib/format.js";
import { AudioQueue } from "../lib/queue.js";
import type { AudioTrack } from "../lib/types.js";
import { handleVoiceStateChange } from "../listeners.js";
import { clearAllVoicePlayers, getGuildVoicePlayer, restoreAudioSessions } from "../player.js";
import {
  buildFallbackSearchQuery,
  classifyAudioUrl,
  parseOpenGraphMetadata,
  resolvedLavalinkTracks,
  resolveQueryOnline,
  splitTitleArtist,
} from "../search.js";
import { getAudioManager } from "../service.js";

function track(id: string, durationMs = 180_000): AudioTrack {
  return {
    id,
    title: `Track ${id}`,
    author: "Test Artist",
    durationMs,
    uri: `https://example.com/${id}`,
    requesterId: "123456789012345678",
    requesterTag: "Tester#0001",
  };
}

function fakeChannel(id = "voice-channel") {
  return {
    id,
    isVoiceBased: () => true,
    members: [{ user: { bot: false } }],
    guild: { shardId: 0, channels: { cache: new Map() }, members: { me: null } },
  };
}

beforeEach(() => {
  clearAllVoicePlayers();
  audio.reset();
  resolvedLavalinkTracks.clear();
  getAudioManager().clear();
  vi.unstubAllGlobals();
});

describe("volume control", () => {
  it("applies the volume to the live player, persists it, and restores it", async () => {
    const services = createMockModuleServices({ moduleName: "audio" });
    const guildId = "111111111111111111";
    const manager = getAudioManager();
    const queue = manager.getOrCreateQueue(guildId, { defaultVolume: 100 });

    const player = getGuildVoicePlayer(guildId, () => queue);
    player.setServicesGetter(() => services);
    await player.connect(fakeChannel() as never);

    const applied = await player.setVolume(42);
    expect(applied).toBe(42);
    const live = audio.players.get(guildId);
    expect(live?.volume).toBe(420);
    expect(await services.data.guild(guildId).get("volume")).toBe(42);

    clearAllVoicePlayers();
    audio.players.clear();
    manager.deleteQueue(guildId);

    const restoredQueue = manager.getOrCreateQueue(guildId, { defaultVolume: 100 });
    const restoredPlayer = getGuildVoicePlayer(guildId, () => restoredQueue);
    restoredPlayer.setServicesGetter(() => services);
    await restoredPlayer.connect(fakeChannel() as never);

    expect(restoredQueue.volume).toBe(42);
    expect(audio.players.get(guildId)?.volume).toBe(420);
  });
});

describe("playlist resolution", () => {
  it("returns every playlist track bounded by the resolve limit", async () => {
    const requester = { id: "123", tag: "User#0001" };
    const resolved = await resolveQueryOnline(
      "https://www.youtube.com/playlist?list=test",
      requester,
    );
    expect(resolved.isPlaylist).toBe(true);
    expect(resolved.playlistName).toBe("Test Mix");
    expect(resolved.tracks).toHaveLength(3);
    expect(resolved.tracks.map((entry) => entry.title)).toEqual([
      "Song 1",
      "Song 2",
      "Song 3",
    ]);

    const limited = await resolveQueryOnline(
      "https://www.youtube.com/playlist?list=test",
      requester,
      2,
    );
    expect(limited.tracks).toHaveLength(2);
  });
});

describe("seek bounds", () => {
  it("parses seconds and timestamps and rejects malformed input", () => {
    expect(parseSeekPosition("90")).toBe(90_000);
    expect(parseSeekPosition("1:30")).toBe(90_000);
    expect(parseSeekPosition("1:02:03")).toBe(3_723_000);
    expect(parseSeekPosition("")).toBeNull();
    expect(parseSeekPosition("1:9a")).toBeNull();
    expect(parseSeekPosition("1:99")).toBeNull();
    expect(parseSeekPosition("1:2:3:4")).toBeNull();
  });

  it("clamps seeks to the track duration on the live player", async () => {
    const services = createMockModuleServices({ moduleName: "audio" });
    const guildId = "222222222222222222";
    const queue = new AudioQueue(guildId);
    const entry = track("seek", 200_000);
    queue.enqueue(entry);
    const player = getGuildVoicePlayer(guildId, () => queue);
    player.setServicesGetter(() => services);
    await player.connect(fakeChannel() as never);
    await player.playTrack(queue.currentTrack!);

    expect(await player.seek(-5_000)).toBe(0);
    expect(await player.seek(500_000)).toBe(200_000);
    const live = audio.players.get(guildId);
    expect(live?.calls.seek.at(-1)).toBe(200_000);
  });
});

describe("previous navigation", () => {
  it("plays the previous track from the history", async () => {
    const services = createMockModuleServices({ moduleName: "audio" });
    const guildId = "333333333333333333";
    const first = track("one");
    const second = track("two");
    const queue = new AudioQueue(guildId);
    queue.enqueue([first, second]);
    const player = getGuildVoicePlayer(guildId, () => queue);
    player.setServicesGetter(() => services);
    await player.connect(fakeChannel() as never);
    await player.playTrack(queue.currentTrack!);

    queue.next();
    await player.playTrack(queue.currentTrack!);
    const previous = await player.previous();

    expect(previous?.id).toBe(first.id);
    expect(queue.currentTrack?.id).toBe(first.id);
    expect(queue.tracks[0]?.id).toBe(second.id);
    expect(audio.players.get(guildId)?.calls.played.at(-1)).toBe(
      `enc:${first.uri}`,
    );
  });
});

describe("session restore", () => {
  it("restores the saved current track, queue, volume, and position exactly", async () => {
    const services = createMockModuleServices({ moduleName: "audio" });
    const guildId = "444444444444444444";
    const current = track("saved-current", 200_000);
    const upcoming = track("saved-next");
    const channel = fakeChannel();
    const guild = {
      id: guildId,
      channels: { cache: new Map([["voice-channel", channel]]) },
      members: { me: { voice: { channel } } },
    };
    (services.client.guilds.cache as Map<string, unknown>).set(guildId, guild);

    const accessor = services.data.guild(guildId);
    await accessor.set(
      "activeSession",
      {
        guildId,
        voiceChannelId: "voice-channel",
        textChannelId: null,
        track: current,
        queue: [upcoming],
        volume: 42,
        loopMode: "off",
        autoplay: false,
        positionMs: 45_000,
        savedAt: Date.now(),
      },
      { ttlMs: 7_200_000 },
    );

    // The in-memory module-data helper omits `guildId` from listed rows,
    // unlike the Prisma helper, so fill it for this restore test.
    const listModuleData = services.db.moduleData.list.bind(
      services.db.moduleData,
    );
    services.db.moduleData.list = (async (query: never) => {
      const page = await listModuleData(query);
      return {
        ...page,
        rows: page.rows.map((row) => ({ ...row, guildId })),
      };
    }) as typeof services.db.moduleData.list;

    const manager = getAudioManager();
    manager.getOrCreateQueue(guildId);
    await restoreAudioSessions(
      services,
      (id) => manager.getQueue(id),
      (id) => getGuildVoicePlayer(id, () => manager.getQueue(id)),
    );

    const queue = manager.getQueue(guildId);
    expect(queue?.currentTrack?.id).toBe(current.id);
    expect(queue?.tracks.map((entry) => entry.id)).toEqual([upcoming.id]);
    expect(queue?.volume).toBe(42);
    const live = audio.players.get(guildId);
    expect(live?.calls.seek).toContain(45_000);
    expect(live?.calls.volume.at(-1)).toBe(420);
  });
});

describe("streaming link fallbacks", () => {
  it("classifies provider hosts and builds a title+artist search", () => {
    expect(classifyAudioUrl("https://open.spotify.com/track/abc")).toBe(
      "spotify",
    );
    expect(classifyAudioUrl("https://music.apple.com/us/album/x/1")).toBe(
      "apple-music",
    );
    expect(classifyAudioUrl("https://www.deezer.com/track/1")).toBe("deezer");
    expect(classifyAudioUrl("https://tidal.com/track/1")).toBe("tidal");
    expect(classifyAudioUrl("https://www.youtube.com/watch?v=abc")).toBeNull();

    expect(
      buildFallbackSearchQuery({ title: "One More Time", artist: "Daft Punk" }),
    ).toBe("Daft Punk One More Time");
    expect(
      splitTitleArtist("One More Time - song by Daft Punk | Spotify"),
    ).toEqual({ title: "One More Time", artist: "Daft Punk" });
    expect(
      parseOpenGraphMetadata(
        '<meta property="og:title" content="One More Time - song by Daft Punk" /><meta property="og:image" content="https://img/x.jpg" />',
      ),
    ).toEqual({
      title: "One More Time",
      artist: "Daft Punk",
      artworkUrl: "https://img/x.jpg",
    });
    expect(
      parseOpenGraphMetadata(
        '<meta content="Don\'t Start Now - song by Dua Lipa" property="og:title">',
      ),
    ).toEqual({ title: "Don't Start Now", artist: "Dua Lipa" });
  });

  it("resolves a Spotify link through oEmbed metadata and a YouTube search", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            title: "One More Time",
            author_name: "Daft Punk",
            thumbnail_url: "https://img/cover.jpg",
          }),
          { status: 200 },
        ),
      ),
    );

    const resolved = await resolveQueryOnline(
      "https://open.spotify.com/track/abc",
      { id: "123", tag: "User#0001" },
    );

    expect(resolved.isPlaylist).toBe(false);
    expect(resolved.tracks).toHaveLength(1);
    expect(resolved.source).toBe("Spotify");
    expect(resolved.tracks[0]?.source).toBe("Spotify");
    expect(audio.queries).toContain("ytmsearch:Daft Punk One More Time");
  });

  it("never fabricates a track when the fallback search is empty", async () => {
    audio.state.available = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    const resolved = await resolveQueryOnline(
      "https://open.spotify.com/track/missing",
      { id: "123", tag: "User#0001" },
    );
    expect(resolved.tracks).toEqual([]);
  });
});

describe("stuck recovery", () => {
  it("skips a stuck track even while loop:track is enabled", async () => {
    const services = createMockModuleServices({ moduleName: "audio" });
    const guildId = "555555555555555555";
    const first = track("stuck");
    const second = track("next");
    const queue = new AudioQueue(guildId);
    queue.enqueue([first, second]);
    queue.setLoopMode("track");
    const player = getGuildVoicePlayer(guildId, () => queue);
    player.setServicesGetter(() => services);
    await player.connect(fakeChannel() as never);
    await player.playTrack(queue.currentTrack!);

    await player.handleStuck();

    expect(queue.currentTrack?.id).toBe(second.id);
    expect(audio.players.get(guildId)?.calls.played.at(-1)).toBe(
      `enc:${second.uri}`,
    );
  });
});

describe("empty voice channel handling", () => {
  it("pauses playback immediately and disconnects after the configured delay", async () => {
    vi.useFakeTimers();
    try {
      const services = createMockModuleServices({ moduleName: "audio" });
      const guildId = "666666666666666666";
      const manager = getAudioManager();
      const queue = manager.getOrCreateQueue(guildId);
      queue.enqueue(track("playing"));
      const channel = fakeChannel();
      const guild = {
        id: guildId,
        voiceStates: { cache: new Map() },
        members: { me: { voice: { channel } } },
      };
      const player = getGuildVoicePlayer(guildId, () => queue);
      player.setServicesGetter(() => services);
      await player.connect(channel as never);

      await handleVoiceStateChange(
        { guild } as never,
        { guild } as never,
        services,
      );

      expect(queue.state).toBe("paused");
      expect(audio.players.get(guildId)?.calls.paused.at(-1)).toBe(true);

      vi.advanceTimersByTime(179_000);
      expect(audio.leaveCalls).toHaveLength(0);
      vi.advanceTimersByTime(1_000);
      expect(audio.leaveCalls).toContain(guildId);
    } finally {
      vi.useRealTimers();
    }
  });
});
