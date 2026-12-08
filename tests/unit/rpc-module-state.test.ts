import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createModuleHandler } from "../../src/core/rpc/guilds.ts";

const GuildId = "123456789012345678";
const OwnerId = "223456789012345678";

function request(body: unknown, method = "POST", remoteAddress = "127.0.0.1") {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as never as {
    method: string;
    headers: Record<string, string>;
    url: string;
    socket: { remoteAddress: string };
  };
  req.method = method;
  req.headers = {};
  req.url = `/api/v1/guilds/${GuildId}/modules/demo/state`;
  req.socket = { remoteAddress };
  return req;
}

function response() {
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

function clientFor() {
  const guild = {
    id: GuildId,
    members: {
      fetch: async () => ({ id: OwnerId, permissions: { has: () => true } }),
    },
  };
  return {
    guilds: {
      cache: new Map([[GuildId, guild]]),
      fetch: async () => guild,
    },
  };
}

function actorDeps() {
  return {
    client: clientFor() as never,
    permits: { explainPermit: vi.fn() } as never,
    config: { get: vi.fn(async () => false) } as never,
  };
}

describe("createModuleHandler", () => {
  beforeEach(() => {
    process.env.OWNER_IDS = OwnerId;
  });

  afterEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("resyncs guild commands and invalidates cache after applying a module state change", async () => {
    const setEnabled = vi.fn(async () => {});
    const syncCommands = vi.fn(async () => {});
    const invalidate = vi.fn(async () => {});
    const handler = createModuleHandler({
      moduleLoader: {
        listGlobal: () => [{ name: "demo" }] as never,
        setEnabled,
        isEnabled: () => false,
      },
      ...actorDeps(),
      syncCommands,
      invalidation: { invalidate },
      token: undefined,
    });

    const res = response();
    await handler(
      request({ enabled: false, actorId: OwnerId }) as never,
      res as never,
    );

    expect(setEnabled).toHaveBeenCalledWith("demo", GuildId, false);
    expect(syncCommands).toHaveBeenCalledWith(GuildId);
    expect(invalidate).toHaveBeenCalledWith([
      `modules:${GuildId}:demo:0`,
    ]);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ module: "demo", enabled: false });
  });

  it("rejects unauthenticated requests from non-loopback addresses", async () => {
    const setEnabled = vi.fn(async () => {});
    const handler = createModuleHandler({
      moduleLoader: {
        listGlobal: () => [{ name: "demo" }] as never,
        setEnabled,
        isEnabled: () => false,
      },
      ...actorDeps(),
      token: undefined,
    });

    const res = response();
    await handler(
      request({ enabled: false, actorId: OwnerId }, "POST", "203.0.113.5") as never,
      res as never,
    );

    expect(res.statusCode).toBe(401);
    expect(setEnabled).not.toHaveBeenCalled();
  });

  it("requires a matching bearer token when a secret is configured", async () => {
    const setEnabled = vi.fn(async () => {});
    const handler = createModuleHandler({
      moduleLoader: {
        listGlobal: () => [{ name: "demo" }] as never,
        setEnabled,
        isEnabled: () => false,
      },
      ...actorDeps(),
      token: "secret",
    });

    const unauthorized = response();
    await handler(
      request({ enabled: false, actorId: OwnerId }) as never,
      unauthorized as never,
    );
    expect(unauthorized.statusCode).toBe(401);
    expect(setEnabled).not.toHaveBeenCalled();

    const authorized = response();
    const req = request({ enabled: false, actorId: OwnerId });
    req.headers.authorization = "Bearer secret";
    await handler(req as never, authorized as never);
    expect(authorized.statusCode).toBe(200);
    expect(setEnabled).toHaveBeenCalledWith("demo", GuildId, false);
  });

  it("rejects an actor without Manage Server", async () => {
    delete process.env.OWNER_IDS;
    const setEnabled = vi.fn(async () => {});
    const handler = createModuleHandler({
      moduleLoader: {
        listGlobal: () => [{ name: "demo" }] as never,
        setEnabled,
        isEnabled: () => false,
      },
      client: {
        guilds: {
          cache: new Map([
            [
              GuildId,
              {
                id: GuildId,
                members: {
                  fetch: async () => ({
                    id: OwnerId,
                    permissions: { has: () => false },
                  }),
                },
              },
            ],
          ]),
          fetch: async () => null,
        },
      } as never,
      permits: {
        explainPermit: async () => ({ allowed: false, rows: [] }),
        hasWhitelistScope: async () => false,
      } as never,
      config: { get: async () => true } as never,
      token: undefined,
    });

    const res = response();
    await handler(
      request({ enabled: false, actorId: OwnerId }) as never,
      res as never,
    );

    expect(res.statusCode).toBe(403);
    expect(setEnabled).not.toHaveBeenCalled();
  });
});
