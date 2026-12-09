import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  DefaultRateLimitPolicy,
  rateLimitHeaders,
  SlidingWindowRateLimiter,
} from "../../src/core/rpc/rateLimit.js";
import { createRpcRouter, RpcRouteRegistry } from "../../src/core/rpcRouter.js";

const GuildId = "123456789012345678";
const Token = "rpc-secret";

function makeReq(
  method: string,
  url: string,
  options: { token?: string; remoteAddress?: string } = {},
): IncomingMessage {
  const req = Readable.from([]) as unknown as IncomingMessage;
  req.method = method;
  req.url = url;
  req.headers = options.token
    ? { authorization: `Bearer ${options.token}` }
    : {};
  req.socket = {
    remoteAddress: options.remoteAddress ?? "127.0.0.1",
  } as IncomingMessage["socket"];
  return req;
}

function makeRes() {
  const headers = new Map<string, string>();
  let body = "";
  const res = {
    statusCode: 200,
    writableEnded: false,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    end(chunk?: string) {
      body = chunk ?? "";
      this.writableEnded = true;
    },
  };
  return {
    res: res as never,
    status: () => res.statusCode,
    body: () => (body ? JSON.parse(body) : null),
    header: (name: string) => headers.get(name.toLowerCase()),
  };
}

function buildRouter(options: { rateLimit?: { max: number; windowMs: number } }) {
  const rpcRegistry = new RpcRouteRegistry();
  rpcRegistry.register(
    {
      path: "/api/v1/guilds/:guildId/ping",
      method: "GET",
      handler(ctx) {
        ctx.finish(200, { ok: true, guildId: ctx.params.guildId });
      },
    },
    {
      module: "test",
      services: {
        client: { guilds: { cache: new Map() } },
      } as never,
    },
  );

  const router = createRpcRouter({
    client: {
      user: { tag: "Lumi" },
      guilds: { cache: new Map() },
      users: { cache: new Map() },
      isReady: () => true,
    } as never,
    prisma: {} as never,
    healthMonitor: {
      runChecks: async () => ({ healthy: true, results: [] }),
    } as never,
    moduleLoader: { listGlobal: () => [], isEnabled: () => true } as never,
    addons: {} as never,
    permits: {} as never,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    token: Token,
    rateLimit: options.rateLimit,
    rateLimiter: new SlidingWindowRateLimiter(
      options.rateLimit ?? DefaultRateLimitPolicy,
    ),
    getSyncGuildCommands: () => undefined,
    configCache: { delete: async () => {} },
    configService: {
      get: async () => undefined,
      set: async () => undefined,
      reset: async () => undefined,
    },
    rpcRegistry,
  });
  return router;
}

describe("SlidingWindowRateLimiter", () => {
  it("allows up to the limit and rejects until the window slides", () => {
    const limiter = new SlidingWindowRateLimiter(
      { max: 2, windowMs: 1_000 },
      16,
    );

    expect(limiter.take("caller", 0)).toMatchObject({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    });
    expect(limiter.take("caller", 10)).toMatchObject({
      allowed: true,
      remaining: 0,
    });

    const blocked = limiter.take("caller", 20);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.resetAtMs).toBe(1_000);
    expect(blocked.retryAfterSeconds).toBe(1);

    expect(limiter.take("caller", 1_001).allowed).toBe(true);
  });

  it("keeps the caller table bounded", () => {
    const limiter = new SlidingWindowRateLimiter(
      { max: 1, windowMs: 1_000 },
      2,
    );
    for (let index = 0; index < 10; index++) {
      limiter.take(`caller-${index}`, index);
    }
    expect(limiter.size).toBeLessThanOrEqual(2);
  });
});

describe("createRpcRouter auth and rate limiting", () => {
  it("rejects missing and mismatched tokens before any route runs", async () => {
    const router = buildRouter({});

    for (const req of [
      makeReq("GET", "/api/v1/guilds/123/ping"),
      makeReq("GET", "/api/v1/guilds/123/ping", { token: "wrong" }),
      makeReq("GET", "/api/v1/status"),
      makeReq("GET", "/api/v1/status", { token: "wrong" }),
    ]) {
      const out = makeRes();
      await router(req, out.res);
      expect(out.status()).toBe(401);
      expect(out.body()).toEqual({ error: "unauthorized" });
    }
  });

  it("accepts the configured token and emits rate-limit headers", async () => {
    const router = buildRouter({});
    const out = makeRes();

    await router(
      makeReq("GET", `/api/v1/guilds/${GuildId}/ping`, { token: Token }),
      out.res,
    );

    expect(out.status()).toBe(200);
    expect(out.body()).toEqual({ ok: true, guildId: GuildId });
    expect(out.header("x-ratelimit-limit")).toBe("300");
    expect(out.header("x-ratelimit-remaining")).toBe("299");
    expect(Number(out.header("x-ratelimit-reset"))).toBeGreaterThan(0);
  });

  it("returns 429 with Retry-After once the window is exhausted", async () => {
    const router = buildRouter({ rateLimit: { max: 1, windowMs: 60_000 } });

    const first = makeRes();
    await router(
      makeReq("GET", `/api/v1/guilds/${GuildId}/ping`, { token: Token }),
      first.res,
    );
    expect(first.status()).toBe(200);

    const second = makeRes();
    await router(
      makeReq("GET", `/api/v1/guilds/${GuildId}/ping`, { token: Token }),
      second.res,
    );
    expect(second.status()).toBe(429);
    expect(second.body()).toEqual({ error: "rate_limited" });
    expect(Number(second.header("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(second.header("x-ratelimit-remaining")).toBe("0");
  });

  it("formats rate-limit headers from a decision", () => {
    expect(
      rateLimitHeaders({
        allowed: false,
        limit: 10,
        remaining: 0,
        resetAtMs: 65_000,
        retryAfterSeconds: 5,
      }),
    ).toEqual({
      "x-ratelimit-limit": "10",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "65",
    });
  });
});
