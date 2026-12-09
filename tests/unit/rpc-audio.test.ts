import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { AudioManager } from "../../modules/community/audio/lib/manager.js";
import type { AudioTrack } from "../../modules/community/audio/lib/types.js";
import { createAudioRpcRoutes } from "../../modules/community/audio/rpc.ts";
import type { ResolvedQuery } from "../../modules/community/audio/search.js";
import { SlidingWindowRateLimiter } from "../../src/core/rpc/rateLimit.ts";
import { createRpcRouter, RpcRouteRegistry } from "../../src/core/rpcRouter.ts";

const TestGuildId = "123456789012345678";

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

function buildAudioRouter(
  audioManager: AudioManager,
  resolver?: () => ResolvedQuery,
  token?: string,
) {
  const guildsCache = new Map([[TestGuildId, { id: TestGuildId }]]);
  const client = {
    user: { tag: "Lumi" },
    guilds: { cache: guildsCache },
    users: { cache: new Map() },
    isReady: () => true,
  } as never;
  const rpcRegistry = new RpcRouteRegistry();
  const fakePlayer = createFakePlayer(audioManager, TestGuildId);
  for (const route of createAudioRpcRoutes(audioManager, {
    getPlayer: () => fakePlayer as never,
    resolveQuery: async () =>
      resolver?.() ?? { tracks: [], isPlaylist: false },
  })) {
    rpcRegistry.register(route, {
      module: "audio",
      services: { client } as never,
    });
  }
  return createRpcRouter({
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
    token,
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
}

function createMockRequest(
  url: string,
  method = "GET",
  body?: unknown,
  token?: string,
) {
  const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body))] : [];
  const req = Readable.from(chunks) as unknown as {
    method: string;
    headers: Record<string, string>;
    url: string;
    socket: { remoteAddress: string };
  };
  req.method = method;
  req.headers = token ? { authorization: `Bearer ${token}` } : {};
  req.url = url;
  req.socket = { remoteAddress: "127.0.0.1" };
  return req;
}

function createMockResponse() {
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
  return res;
}

async function postControl(
  handler: ReturnType<typeof createRpcRouter>,
  body: unknown,
) {
  const req = createMockRequest(
    `/api/v1/guilds/${TestGuildId}/audio/control`,
    "POST",
    body,
    "secret",
  );
  const res = createMockResponse();
  await handler(req as never, res as never);
  return {
    status: res.statusCode,
    payload: JSON.parse(res.body) as {
      ok: boolean;
      error?: string;
      stats?: {
        state: string;
        volume: number;
        positionMs: number;
        currentTrack: { title: string } | null;
      };
    },
  };
}

describe("Audio RPC Endpoints", () => {
  it("returns null stats when no queue exists for a guild", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(audioManager);

    const req = createMockRequest(`/api/v1/guilds/${TestGuildId}/audio`, "GET");
    const res = createMockResponse();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    const parsed = JSON.parse(res.body) as { ok: boolean; stats: unknown };
    expect(parsed.ok).toBe(true);
    expect(parsed.stats).toBe(null);
  });

  it("routes play, pause, volume, and seek through the live player", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(
      audioManager,
      () => ({
        tracks: [track("1", 200_000)],
        isPlaylist: false,
      }),
      "secret",
    );

    const play = await postControl(handler, {
      action: "play",
      query: "Lofi Beats",
    });
    expect(play.status).toBe(200);
    expect(play.payload.stats?.currentTrack?.title).toBe("Track 1");
    expect(play.payload.stats?.state).toBe("playing");

    const pause = await postControl(handler, { action: "pause" });
    expect(pause.status).toBe(200);
    expect(pause.payload.stats?.state).toBe("paused");

    const resume = await postControl(handler, { action: "resume" });
    expect(resume.status).toBe(200);
    expect(resume.payload.stats?.state).toBe("playing");

    const volume = await postControl(handler, {
      action: "volume",
      volume: 45,
    });
    expect(volume.status).toBe(200);
    expect(volume.payload.stats?.volume).toBe(45);

    const seek = await postControl(handler, {
      action: "seek",
      position: 60_000,
    });
    expect(seek.status).toBe(200);
    expect(seek.payload.stats?.positionMs).toBe(60_000);
  });

  it("rejects out-of-range seeks and controls that are not available", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(
      audioManager,
      () => ({ tracks: [track("1", 90_000)], isPlaylist: false }),
      "secret",
    );
    await postControl(handler, { action: "play", query: "Anything" });

    const outOfRange = await postControl(handler, {
      action: "seek",
      position: 120_000,
    });
    expect(outOfRange.status).toBe(400);

    await postControl(handler, { action: "stop" });
    const pauseWhenIdle = await postControl(handler, { action: "pause" });
    expect(pauseWhenIdle.status).toBe(409);
  });

  it("rejects unauthorized calls when token is required", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(audioManager, undefined, "required-secret");

    const req = createMockRequest(`/api/v1/guilds/${TestGuildId}/audio`, "GET");
    const res = createMockResponse();

    await handler(req as never, res as never);
    expect(res.statusCode).toBe(401);
  });

  it("rejects invalid or unknown guild IDs with 400/404", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(audioManager);

    const invalidReq = createMockRequest(
      "/api/v1/guilds/not-a-snowflake/audio/control",
      "POST",
      { action: "pause" },
    );
    const invalidRes = createMockResponse();
    await handler(invalidReq as never, invalidRes as never);
    expect(invalidRes.statusCode).toBe(400);

    const unknownReq = createMockRequest(
      "/api/v1/guilds/999999999999999999/audio/control",
      "POST",
      { action: "pause" },
    );
    const unknownRes = createMockResponse();
    await handler(unknownReq as never, unknownRes as never);
    expect(unknownRes.statusCode).toBe(404);
  });
});
