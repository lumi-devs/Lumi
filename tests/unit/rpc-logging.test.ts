import { beforeEach, describe, expect, it, vi } from "vitest";
import { loggingRpcRoutes } from "../../modules/logging/logs/rpc.ts";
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

const ConfigPath = "/api/v1/guilds/:guildId/logs/config";
const ChannelId = "723456789012345678";
const UnknownChannelId = "999999999999999999";

interface ServicesOptions {
  allow?: boolean;
  stored?: Record<string, unknown>;
  save?: (guildId: string, key: string, value: unknown) => Promise<void>;
}

function services(options: ServicesOptions = {}) {
  const guild = fakeGuild({
    members: [
      fakeMember(AdminId, { permissions: true }),
      fakeMember(MemberId),
    ],
    channels: [ChannelId],
  });
  return rpcServices({
    guilds: [guild],
    permit: () => options.allow ?? true,
    moduleConfig: {
      read: async () => options.stored,
      save: options.save ?? (async () => undefined),
    },
  });
}

describe("logging module RPC config", () => {
  beforeEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("returns the validated config with schema defaults", async () => {
    const result = await callRoute(
      findRoute(loggingRpcRoutes, ConfigPath, "GET"),
      services({ stored: { membersLogChannel: ChannelId } }),
      { query: { actorId: AdminId } },
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      config: {
        membersLogChannel: ChannelId,
        messageLogChannel: null,
        logMemberJoins: true,
        ignoredChannels: [],
      },
    });
  });

  it("saves a valid channel and toggle patch", async () => {
    const save = vi.fn(async () => undefined);
    const result = await callRoute(
      findRoute(loggingRpcRoutes, ConfigPath, "POST"),
      services({ save }),
      {
        body: {
          actorId: AdminId,
          config: { messageLogChannel: ChannelId, logMessageEdits: false },
        },
      },
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      config: { messageLogChannel: ChannelId, logMessageEdits: false },
    });
    expect(save).toHaveBeenCalledWith(
      GuildId,
      "logs",
      expect.objectContaining({ messageLogChannel: ChannelId }),
    );
  });

  it("rejects a channel id that is not in the guild", async () => {
    const save = vi.fn(async () => undefined);
    const result = await callRoute(
      findRoute(loggingRpcRoutes, ConfigPath, "POST"),
      services({ save }),
      {
        body: {
          actorId: AdminId,
          config: { messageLogChannel: UnknownChannelId },
        },
      },
    );

    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: `channel_not_found: ${UnknownChannelId}`,
    });
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects unknown fields and non-boolean toggles", async () => {
    const route = findRoute(loggingRpcRoutes, ConfigPath, "POST");
    const base = services();

    const unknown = await callRoute(route, base, {
      body: { actorId: AdminId, config: { logEverything: true } },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toEqual({ error: "unknown_field: logEverything" });

    const badToggle = await callRoute(route, base, {
      body: { actorId: AdminId, config: { logMessageEdits: "yes" } },
    });
    expect(badToggle.status).toBe(400);
    expect(badToggle.body).toEqual({ error: "invalid_toggle: logMessageEdits" });
  });

  it("rejects ignored channel lists that are not snowflakes", async () => {
    const result = await callRoute(
      findRoute(loggingRpcRoutes, ConfigPath, "POST"),
      services(),
      {
        body: {
          actorId: AdminId,
          config: { ignoredChannels: ["not-a-channel"] },
        },
      },
    );

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "invalid_ignored_channels" });
  });

  it("denies members without the admin permit", async () => {
    const result = await callRoute(
      findRoute(loggingRpcRoutes, ConfigPath, "POST"),
      services({ allow: false }),
      {
        body: { actorId: MemberId, config: { logMessageEdits: false } },
      },
    );

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "forbidden" });
  });

  it("denies cross-guild requests", async () => {
    const result = await callRoute(
      findRoute(loggingRpcRoutes, ConfigPath, "GET"),
      services(),
      { guildId: OtherGuildId, query: { actorId: AdminId } },
    );

    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: "guild_not_found" });
  });
});
