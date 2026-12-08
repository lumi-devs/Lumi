import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPermitsHandler } from "../../src/core/rpc/permits.ts";

const GuildId = "123456789012345678";
const OwnerId = "223456789012345678";
const PermitId = 7;

function request(body: unknown, path: string) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as never as {
    method: string;
    headers: Record<string, string>;
    url: string;
    socket: { remoteAddress: string };
  };
  req.method = "POST";
  req.headers = { authorization: "Bearer secret" };
  req.url = path;
  req.socket = { remoteAddress: "127.0.0.1" };
  return req;
}

function response() {
  return {
    statusCode: 0,
    body: "",
    setHeader() {},
    end(body: string) {
      this.body = body;
    },
  };
}

function clientFor(member: unknown) {
  const guild = {
    id: GuildId,
    members: { fetch: async () => member },
  };
  return {
    guilds: {
      cache: new Map([[GuildId, guild]]),
      fetch: async () => guild,
    },
  };
}

describe("permits RPC", () => {
  afterEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("creates permits through the repository with owner privileges", async () => {
    process.env.OWNER_IDS = OwnerId;
    const createPermit = vi.fn(async () => ({
      id: PermitId,
      name: "Helpers",
      number: 3,
    }));
    const handler = createPermitsHandler({
      client: clientFor({
        id: OwnerId,
        permissions: { has: () => true },
      }) as never,
      prisma: {} as never,
      permits: { createPermit } as never,
      config: { get: async () => false },
      token: "secret",
    });

    const res = response();
    await handler(
      request(
        {
          actorId: OwnerId,
          name: "Helpers",
          nodes: ["*"],
          polarity: "Grant",
          position: 0,
          expiresAt: null,
          timezone: null,
          whitelistScopes: [],
        },
        `/api/v1/guilds/${GuildId}/permits`,
      ) as never,
      res as never,
    );

    expect(res.statusCode).toBe(200);
    expect(createPermit).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: GuildId,
        name: "Helpers",
        nodes: ["*"],
        privileged: true,
      }),
    );
    expect(JSON.parse(res.body)).toEqual({
      permit: { id: PermitId, name: "Helpers", number: 3 },
    });
  });

  it("rejects an actor who is not in the guild", async () => {
    delete process.env.OWNER_IDS;
    const createPermit = vi.fn();
    const handler = createPermitsHandler({
      client: clientFor(null) as never,
      prisma: {} as never,
      permits: { createPermit } as never,
      config: { get: async () => true },
      token: "secret",
    });

    const res = response();
    await handler(
      request(
        {
          actorId: OwnerId,
          name: "Helpers",
          nodes: ["mod.ban"],
          polarity: "Grant",
          position: 0,
          expiresAt: null,
          timezone: null,
          whitelistScopes: [],
        },
        `/api/v1/guilds/${GuildId}/permits`,
      ) as never,
      res as never,
    );

    expect(res.statusCode).toBe(403);
    expect(createPermit).not.toHaveBeenCalled();
  });
});
