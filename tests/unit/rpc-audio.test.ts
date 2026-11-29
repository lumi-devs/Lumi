import { Readable } from "node:stream";
import { AudioManager } from "@lumi/audio";
import { describe, expect, it } from "vitest";
import { createAudioHandler } from "../../src/core/rpc/audio.ts";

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
    const handler = createAudioHandler({ audioManager, token: undefined });

    const req = createMockRequest("/api/v1/guilds/guild-123/audio", "GET");
    const res = createMockResponse();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    const parsed = JSON.parse(res.body) as { ok: boolean; stats: unknown };
    expect(parsed.ok).toBe(true);
    expect(parsed.stats).toBe(null);
  });

  it("handles audio controls via POST /api/v1/guilds/:guildId/audio/control", async () => {
    const audioManager = new AudioManager();
    const handler = createAudioHandler({ audioManager, token: "secret" });

    // Enqueue track via play action
    const req = createMockRequest(
      "/api/v1/guilds/guild-123/audio/control",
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
      "/api/v1/guilds/guild-123/audio/control",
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
      "/api/v1/guilds/guild-123/audio/control",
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
    const handler = createAudioHandler({
      audioManager,
      token: "required-secret",
    });

    const req = createMockRequest("/api/v1/guilds/guild-123/audio", "GET");
    const res = createMockResponse();

    await handler(req as never, res as never);
    expect(res.statusCode).toBe(401);
  });
});
