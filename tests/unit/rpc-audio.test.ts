import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { AudioManager } from "../../modules/community/audio/lib/manager.js";
import { createAudioRpcRoutes } from "../../modules/community/audio/rpc.ts";
import { createRpcRouter, RpcRouteRegistry } from "../../src/core/rpcRouter.ts";

const TestGuildId = "123456789012345678";

function buildAudioRouter(audioManager: AudioManager, token?: string) {
  const guildsCache = new Map([[TestGuildId, { id: TestGuildId }]]);
  const client = {
    user: { tag: "Lumi" },
    guilds: { cache: guildsCache },
    users: { cache: new Map() },
    isReady: () => true,
  } as never;
  const rpcRegistry = new RpcRouteRegistry();
  for (const route of createAudioRpcRoutes(audioManager)) {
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

describe("Audio RPC Endpoints", () => {
  it("returns null stats when no queue exists for a guild", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(audioManager, undefined);

    const req = createMockRequest(`/api/v1/guilds/${TestGuildId}/audio`, "GET");
    const res = createMockResponse();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    const parsed = JSON.parse(res.body) as { ok: boolean; stats: unknown };
    expect(parsed.ok).toBe(true);
    expect(parsed.stats).toBe(null);
  });

  it("handles audio controls via POST /api/v1/guilds/:guildId/audio/control", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(audioManager, "secret");

    // Enqueue track via play action
    const req = createMockRequest(
      `/api/v1/guilds/${TestGuildId}/audio/control`,
      "POST",
      {
        action: "play",
        query: "Lofi Beats",
      },
      "secret",
    );
    const res = createMockResponse();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    const parsed = JSON.parse(res.body) as {
      ok: boolean;
      stats: { currentTrack: { title: string } | null; queueLength: number };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.stats.currentTrack?.title).toBe("Lofi Beats");

    // Pause audio
    const pauseReq = createMockRequest(
      `/api/v1/guilds/${TestGuildId}/audio/control`,
      "POST",
      { action: "pause" },
      "secret",
    );
    const pauseRes = createMockResponse();
    await handler(pauseReq as never, pauseRes as never);

    expect(pauseRes.statusCode).toBe(200);
    const pauseParsed = JSON.parse(pauseRes.body) as {
      ok: boolean;
      stats: { state: string };
    };
    expect(pauseParsed.stats.state).toBe("paused");

    // Adjust volume
    const volReq = createMockRequest(
      `/api/v1/guilds/${TestGuildId}/audio/control`,
      "POST",
      { action: "volume", volume: 45 },
      "secret",
    );
    const volRes = createMockResponse();
    await handler(volReq as never, volRes as never);

    expect(volRes.statusCode).toBe(200);
    const volParsed = JSON.parse(volRes.body) as {
      ok: boolean;
      stats: { volume: number };
    };
    expect(volParsed.stats.volume).toBe(45);
  });

  it("rejects unauthorized calls when token is required", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(audioManager, "required-secret");

    const req = createMockRequest(`/api/v1/guilds/${TestGuildId}/audio`, "GET");
    const res = createMockResponse();

    await handler(req as never, res as never);
    expect(res.statusCode).toBe(401);
  });

  it("rejects invalid or unknown guild IDs with 400/404", async () => {
    const audioManager = new AudioManager();
    const handler = buildAudioRouter(audioManager, undefined);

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
