import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { assertModuleConfigSchema } from "../../src/core/modules.ts";
import { createSettingsHandler } from "../../src/core/rpc/settings.ts";

const GuildId = "123456789012345678";
const OwnerId = "223456789012345678";

function request(body: unknown, path: string, authorized = true) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as never as {
    method: string;
    headers: Record<string, string>;
    url: string;
    socket: { remoteAddress: string };
  };
  req.method = "POST";
  req.headers = authorized ? { authorization: "Bearer secret" } : {};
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

function handlerFor(config: unknown, configFields: { key: string }[] = [{ key: "x" }]) {
  const set = vi.fn(async () => {});
  const handler = createSettingsHandler({
    client: clientFor() as never,
    permits: { explainPermit: vi.fn() } as never,
    moduleLoader: {
      getModule: () => ({
        manifest: { name: "demo", configKey: "demo", configFields },
        definition: { config },
      }),
    } as never,
    configService: {
      get: async () => ({}),
      set,
      reset: vi.fn(async () => {}),
    },
    token: "secret",
  });
  return { handler, set };
}

describe("assertModuleConfigSchema", () => {
  it("throws when a module publishes fields without a schema", () => {
    expect(() =>
      assertModuleConfigSchema({
        manifest: { name: "demo", configFields: [{ key: "x" }] },
        definition: { config: { x: null } },
      } as never),
    ).toThrow(/demo.*no Zod config schema/);
  });

  it("accepts a module whose config is a schema", () => {
    expect(() =>
      assertModuleConfigSchema({
        manifest: { name: "demo", configFields: [{ key: "x" }] },
        definition: { config: z.object({ x: z.string() }) },
      } as never),
    ).not.toThrow();
  });

  it("ignores modules without config fields", () => {
    expect(() =>
      assertModuleConfigSchema({
        manifest: { name: "demo", configFields: [] },
        definition: { config: {} },
      } as never),
    ).not.toThrow();
  });
});

describe("settings route", () => {
  afterEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("rejects a patch for a module without a schema", async () => {
    process.env.OWNER_IDS = OwnerId;
    const { handler, set } = handlerFor({ x: null });
    const res = response();

    await handler(
      request(
        { actorId: OwnerId, module: "demo", patch: { x: 1 } },
        `/api/v1/guilds/${GuildId}/settings`,
      ) as never,
      res as never,
    );

    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body)).toEqual({
      error: "module_config_schema_missing",
    });
    expect(set).not.toHaveBeenCalled();
  });

  it("validates and writes a patch through the module schema", async () => {
    process.env.OWNER_IDS = OwnerId;
    const { handler, set } = handlerFor(
      z.object({ x: z.number().int().min(1).default(1) }),
    );
    const res = response();

    await handler(
      request(
        { actorId: OwnerId, module: "demo", patch: { x: 4 } },
        `/api/v1/guilds/${GuildId}/settings`,
      ) as never,
      res as never,
    );

    expect(res.statusCode).toBe(200);
    expect(set).toHaveBeenCalledWith(GuildId, "demo", { x: 4 });
  });

  it("rejects an invalid patch value", async () => {
    process.env.OWNER_IDS = OwnerId;
    const { handler, set } = handlerFor(
      z.object({ x: z.number().int().min(1).default(1) }),
    );
    const res = response();

    await handler(
      request(
        { actorId: OwnerId, module: "demo", patch: { x: 0 } },
        `/api/v1/guilds/${GuildId}/settings`,
      ) as never,
      res as never,
    );

    expect(res.statusCode).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });
});
