import { Readable } from "node:stream";
import { beforeEach, describe, expect, it } from "vitest";
import { AudioManager } from "../../modules/community/audio/lib/manager.js";
import type { AudioTrack } from "../../modules/community/audio/lib/types.js";
import { createAudioRpcRoutes } from "../../modules/community/audio/rpc.ts";
import type { ResolvedQuery } from "../../modules/community/audio/search.js";
import { SlidingWindowRateLimiter } from "../../src/core/rpc/rateLimit.ts";
import { createRpcRouter, RpcRouteRegistry } from "../../src/core/rpcRouter.ts";
import {
  AdminId,
  callRoute,
  fakeGuild,
  fakeMember,
  findRoute,
  GuildId,
  MemberId,
  OtherGuildId,
  rpcServices,
} from "./fixtures/rpc.js";

const AudioPath = "/api/v1/guilds/:guildId/audio";
const ControlPath = "/api/v1/guilds/:guildId/audio/control";

function track(id: string, durationMs = 180_000): AudioTrack {
  return {
    id,
    title: `Track ${id}`,
    author: "Test Artist",
    durationMs,
    uri: `https://example.com/${id}`,
    requesterId: "dashboard",
    requesterTag: "Dashboard User",
  };
}

function createFakePlayer(audioManager: AudioManager, guildId: string) {
  const queue = () => audioManager.getOrCreateQueue(guildId);
  return {
    isConnected: () => true,
    startIfIdle: async () => Boolean(queue().currentTrack),
    pause: async () => {
      if (queue().state !== "playing") return false;
      queue().pause();
      return true;
    },
    resume: async () => {
      if (queue().state !== "paused") return false;
      queue().resume();
      return true;
    },
    skip: async () => queue().skip(),
    stop: async () => queue().stop(),
    setVolume: async (volume: number) => queue().setVolume(volume),
    seek: async (position: number) => {
      queue().setPosition(position);
      return position;
    },
    playTrack: async (value: AudioTrack) => {
      queue().enqueue(value);
      return true;
    },
    getPosition: () => queue().positionMs,
  };
}

function buildRoutes(
  audioManager: AudioManager,
  resolver?: () => ResolvedQuery,
) {
  const fakePlayer = createFakePlayer(audioManager, GuildId);
  return createAudioRpcRoutes(audioManager, {
    getPlayer: () => fakePlayer as never,
    resolveQuery: async () => resolver?.() ?? { tracks: [], isPlaylist: false },
  });
}

function services(allow = true) {
  const guild = fakeGuild({
    members: [
      fakeMember(AdminId, { permissions: true }),
      fakeMember(MemberId, { roleIds: [] }),
    ],
  });
  return rpcServices({ guilds: [guild], permit: () => allow });
}

async function getStats(
  handler: ReturnType<typeof buildRoutes>,
  actorId: string,
) {
  return callRoute(findRoute(handler, AudioPath, "GET"), services(), {
    query: { actorId },
  });
}

async function postControl(
  handler: ReturnType<typeof buildRoutes>,
  body: Record<string, unknown>,
) {
  return callRoute(findRoute(handler, ControlPath, "POST"), services(), {
    body,
  });
}

describe("Audio RPC authorization", () => {
  beforeEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("rejects a read without an actor id", async () => {
    const handler = buildRoutes(new AudioManager());

    const result = await callRoute(
      findRoute(handler, AudioPath, "GET"),
      services(),
      { query: {} },
    );

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "invalid_actor" });
  });

  it("rejects a control without an actor id", async () => {
    const handler = buildRoutes(new AudioManager());

    const result = await postControl(handler, { action: "pause" });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "invalid_actor" });
  });

  it("rejects an actor that is not a member of the guild", async () => {
    const handler = buildRoutes(new AudioManager());

    const result = await postControl(handler, {
      actorId: "823456789012345678",
      action: "pause",
    });

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "not_a_member" });
  });

  it("rejects a member without Manage Server or the admin permit", async () => {
    const handler = buildRoutes(new AudioManager());

    const result = await callRoute(
      findRoute(handler, AudioPath, "GET"),
      rpcServices({
        guilds: [
          fakeGuild({
            members: [fakeMember(MemberId, { roleIds: [] })],
          }),
        ],
        permit: () => false,
      }),
      { query: { actorId: MemberId } },
    );

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "forbidden" });
  });

  it("allows a manager to control playback", async () => {
    const handler = buildRoutes(new AudioManager(), () => ({
      tracks: [track("1")],
      isPlaylist: false,
    }));

    const result = await postControl(handler, {
      actorId: AdminId,
      action: "play",
      query: "Lofi Beats",
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      stats: { state: "playing" },
    });
  });

  it("allows a manager to read player stats", async () => {
    const handler = buildRoutes(new AudioManager());

    const result = await getStats(handler, AdminId);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, stats: null });
  });
});

describe("Audio RPC Endpoints", () => {
  it("returns null stats when no queue exists for a guild", async () => {
    const handler = buildRoutes(new AudioManager());

    const result = await getStats(handler, AdminId);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, stats: null });
  });

  it("routes play, pause, volume, and seek through the live player", async () => {
    const handler = buildRoutes(new AudioManager(), () => ({
      tracks: [track("1", 200_000)],
      isPlaylist: false,
    }));

    const play = await postControl(handler, {
      actorId: AdminId,
      action: "play",
      query: "Lofi Beats",
    });
    expect(play.status).toBe(200);
    expect(play.body).toMatchObject({
      stats: { currentTrack: { title: "Track 1" }, state: "playing" },
    });

    const pause = await postControl(handler, {
      actorId: AdminId,
      action: "pause",
    });
    expect(pause.status).toBe(200);
    expect(pause.body).toMatchObject({ stats: { state: "paused" } });

    const resume = await postControl(handler, {
      actorId: AdminId,
      action: "resume",
    });
    expect(resume.status).toBe(200);
    expect(resume.body).toMatchObject({ stats: { state: "playing" } });

    const volume = await postControl(handler, {
      actorId: AdminId,
      action: "volume",
      volume: 45,
    });
    expect(volume.status).toBe(200);
    expect(volume.body).toMatchObject({ stats: { volume: 45 } });

    const seek = await postControl(handler, {
      actorId: AdminId,
      action: "seek",
      position: 60_000,
    });
    expect(seek.status).toBe(200);
    expect(seek.body).toMatchObject({ stats: { positionMs: 60_000 } });
  });

  it("rejects out-of-range seeks and controls that are not available", async () => {
    const handler = buildRoutes(new AudioManager(), () => ({
      tracks: [track("1", 90_000)],
      isPlaylist: false,
    }));
    await postControl(handler, {
      actorId: AdminId,
      action: "play",
      query: "Anything",
    });

    const outOfRange = await postControl(handler, {
      actorId: AdminId,
      action: "seek",
      position: 120_000,
    });
    expect(outOfRange.status).toBe(400);

    await postControl(handler, { actorId: AdminId, action: "stop" });
    const pauseWhenIdle = await postControl(handler, {
      actorId: AdminId,
      action: "pause",
    });
    expect(pauseWhenIdle.status).toBe(409);
  });

  it("rejects invalid or unknown guild IDs with 400/404", async () => {
    const handler = buildRoutes(new AudioManager());

    const invalid = await callRoute(
      findRoute(handler, ControlPath, "POST"),
      services(),
      {
        guildId: "not-a-snowflake",
        body: { actorId: AdminId, action: "pause" },
      },
    );
    expect(invalid.status).toBe(400);

    const unknown = await callRoute(
      findRoute(handler, ControlPath, "POST"),
      services(),
      { guildId: OtherGuildId, body: { actorId: AdminId, action: "pause" } },
    );
    expect(unknown.status).toBe(404);
  });
});

describe("Audio RPC bearer token gate", () => {
  it("rejects unauthorized calls when token is required", async () => {
    const audioManager = new AudioManager();
    const guildsCache = new Map([[GuildId, { id: GuildId }]]);
    const client = {
      user: { tag: "Lumi" },
      guilds: { cache: guildsCache },
      users: { cache: new Map() },
      isReady: () => true,
    } as never;
    const rpcRegistry = new RpcRouteRegistry();
    for (const route of buildRoutes(audioManager)) {
      rpcRegistry.register(route, {
        module: "audio",
        services: { client } as never,
      });
    }
    const handler = createRpcRouter({
      client,
      prisma: {} as never,
      healthMonitor: {
        runChecks: async () => ({ healthy: true, results: [] }),
      } as never,
      moduleLoader: { listGlobal: () => [], isEnabled: () => true } as never,
      addons: {} as never,
      permits: {} as never,
      logger: {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: () => {},
      },
      token: "required-secret",
      rateLimiter: new SlidingWindowRateLimiter(),
      getSyncGuildCommands: () => undefined,
      configCache: { delete: async () => {} },
      configService: {
        get: async () => undefined,
        set: async () => {},
        reset: async () => {},
      },
      rpcRegistry,
    });

    const req = Readable.from([]) as unknown as {
      method: string;
      headers: Record<string, string>;
      url: string;
      socket: { remoteAddress: string };
    };
    req.method = "GET";
    req.headers = {};
    req.url = `/api/v1/guilds/${GuildId}/audio?actorId=${AdminId}`;
    req.socket = { remoteAddress: "127.0.0.1" };
    const res = {
      statusCode: 0,
      body: "",
      headers: {} as Record<string, string>,
      setHeader(name: string, value: string) {
        this.headers[name] = value;
      },
      end(body: string) {
        this.body = body;
      },
    };

    await handler(req as never, res as never);
    expect(res.statusCode).toBe(401);
  });
});
