import { ChannelType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  createTempVoiceChannel,
  TempVcConfigSchema,
} from "../../modules/utility/tempvc/panel.ts";
import { createCacheFacade } from "../../packages/db/src/cache.ts";
import { createInMemoryLockService } from "./fixtures/moduleLocks.ts";

const makeChannel = (
  guild: any,
  id: string,
  name: string,
  channels: Map<string, any>,
  userLimit = 0,
) => {
  const channel: any = {
    id,
    name,
    type: ChannelType.GuildVoice,
    guild,
    members: new Map(),
    userLimit,
    permissionOverwrites: {
      cache: new Map([["everyone", { allow: new Set(), deny: new Set() }]]),
      edit: vi.fn(async () => undefined),
    },
    send: vi.fn(async () => undefined),
    delete: vi.fn(async () => {
      channels.delete(id);
      return channel;
    }),
  };
  channels.set(id, channel);
  return channel;
};

const makeFixture = (guildId: string, userId: string) => {
  const rows = new Map<string, any>();
  const channels = new Map<string, any>();
  let nextChannelId = 1;
  let guild: any;

  const create = vi.fn(async (options: any) => {
    const channel = makeChannel(
      guild,
      `channel-${nextChannelId++}`,
      options.name,
      channels,
      options.userLimit ?? 0,
    );
    return channel;
  });
  const fetch = vi.fn(async (channelId: string) => {
    return channels.get(channelId) ?? null;
  });

  guild = {
    id: guildId,
    roles: { everyone: { id: "everyone" } },
    channels: { cache: channels, create, fetch },
  };

  const tempVcChannel = {
    findMany: vi.fn(async ({ where, orderBy }: any = {}) => {
      let values = [...rows.values()].filter(
        (row) =>
          (!where?.guildId || row.guildId === where.guildId) &&
          (!where?.ownerId || row.ownerId === where.ownerId),
      );
      if (orderBy?.createdAt === "desc") {
        values = values.sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        );
      }
      return values;
    }),
    findUnique: vi.fn(
      async ({ where }: any) => rows.get(where.channelId) ?? null,
    ),
    findFirst: vi.fn(async ({ where }: any) => {
      return (
        [...rows.values()].find(
          (row) =>
            (!where?.guildId || row.guildId === where.guildId) &&
            (!where?.ownerId || row.ownerId === where.ownerId),
        ) ?? null
      );
    }),
    count: vi.fn(async ({ where }: any = {}) => {
      return [...rows.values()].filter(
        (row) =>
          (!where?.guildId || row.guildId === where.guildId) &&
          (!where?.ownerId || row.ownerId === where.ownerId),
      ).length;
    }),
    create: vi.fn(async ({ data }: any) => {
      const row = { ...data, createdAt: new Date() };
      rows.set(row.channelId, row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const row = rows.get(where.channelId);
      if (!row) throw new Error("missing row");
      Object.assign(row, data);
      return row;
    }),
    delete: vi.fn(async ({ where }: any) => {
      const row = rows.get(where.channelId);
      rows.delete(where.channelId);
      return row;
    }),
  };

  const redisKeys = new Map<string, number>();
  const redis = {
    set: vi.fn(
      async (
        key: string,
        _value: string,
        _mode: string,
        ttlMs: number,
        nx?: string,
      ) => {
        if (nx === "NX" && redisKeys.has(key)) return null;
        redisKeys.set(key, Date.now() + ttlMs);
        return "OK";
      },
    ),
    del: vi.fn(async (key: string) => {
      return redisKeys.delete(key) ? 1 : 0;
    }),
    pttl: vi.fn(async (key: string) => {
      const until = redisKeys.get(key);
      return until === undefined ? -2 : Math.max(0, until - Date.now());
    }),
  };

  const setChannel = vi.fn(async (_channel: any) => undefined);
  const disconnect = vi.fn(async () => undefined);
  const send = vi.fn(async (_card: any) => undefined);
  const member = {
    id: userId,
    displayName: "Tester",
    user: { bot: false },
    voice: { channelId: "gen-1", setChannel, disconnect },
    send,
  };

  const cache = createCacheFacade(redis as any);

  const services = {
    client: {
      guilds: {
        cache: new Map([[guildId, guild]]),
      },
    },
    db: {
      cache,
      utility: {
        tempvc: {
          findChannel: (channelId: string) =>
            tempVcChannel.findUnique({ where: { channelId } }),
          listOwned: (ownerGuildId: string, ownerId: string) =>
            tempVcChannel.findMany({
              where: { guildId: ownerGuildId, ownerId },
              orderBy: { createdAt: "desc" },
            }),
          create: async (data: Record<string, unknown>) => {
            try {
              await tempVcChannel.create({ data });
              return true;
            } catch {
              return false;
            }
          },
          update: async (channelId: string, data: Record<string, unknown>) => {
            try {
              await tempVcChannel.update({ where: { channelId }, data });
              return true;
            } catch {
              return false;
            }
          },
          delete: async (channelId: string) => {
            try {
              await tempVcChannel.delete({ where: { channelId } });
            } catch {
              return;
            }
          },
          count: async (where: Record<string, unknown>) => {
            try {
              return await tempVcChannel.count({ where });
            } catch {
              return null;
            }
          },
          listExpired: async () =>
            [...rows.values()].filter(
              (row) =>
                row.expiresAt !== null && row.expiresAt.getTime() <= Date.now(),
            ),
          claimCreateCooldown: (key: string, cooldownMs: number) =>
            cache.setNx(key, "1", cooldownMs),
        },
      },
    },
    locks: createInMemoryLockService(),
    modules: { isEnabled: () => true },
  };

  return {
    guildId,
    userId,
    rows,
    channels,
    redisKeys,
    redis,
    tempVcChannel,
    services,
    member,
    setChannel,
    disconnect,
    send,
    create,
    fetch,
    guild,
  };
};

describe("tempvc creation race handling", () => {
  it("defaults the creation cooldown to 10 seconds", () => {
    expect(TempVcConfigSchema.parse({}).createCooldownMs).toBe(10000);
  });

  it("moves the member back to their existing owned channel", async () => {
    const fixture = makeFixture("guild-existing", "user-existing");
    const existing = makeChannel(
      fixture.guild,
      "existing-channel",
      "Tester's Channel",
      fixture.channels,
    );
    fixture.rows.set(existing.id, {
      guildId: fixture.guildId,
      channelId: existing.id,
      ownerId: fixture.userId,
      expiresAt: new Date(Date.now() - 1000),
      createdAt: new Date(),
    });

    const result = await createTempVoiceChannel(
      fixture.services as any,
      fixture.guildId,
      fixture.member as any,
      TempVcConfigSchema.parse({}),
    );

    expect(result).toBe(existing);
    expect(fixture.create).not.toHaveBeenCalled();
    expect(fixture.setChannel).toHaveBeenCalledWith(existing);
    expect(fixture.rows.get(existing.id)?.expiresAt).toBeNull();
  });

  it("deletes the new channel when the member leaves before the move", async () => {
    const fixture = makeFixture("guild-orphan", "user-orphan");
    fixture.setChannel.mockRejectedValueOnce(new Error("member left"));

    const result = await createTempVoiceChannel(
      fixture.services as any,
      fixture.guildId,
      fixture.member as any,
      TempVcConfigSchema.parse({}),
    );

    expect(result).toBeNull();
    expect(fixture.create).toHaveBeenCalledTimes(1);
    expect(fixture.channels.size).toBe(0);
    expect(fixture.rows.size).toBe(0);
    expect(fixture.redis.del).not.toHaveBeenCalled();
    expect(
      fixture.redisKeys.has(
        `lumi:tempvc:create:${fixture.guildId}:${fixture.userId}`,
      ),
    ).toBe(true);
  });

  it("creates only one channel for concurrent generator joins", async () => {
    const fixture = makeFixture("guild-race", "user-race");

    const [first, second] = await Promise.all([
      createTempVoiceChannel(
        fixture.services as any,
        fixture.guildId,
        fixture.member as any,
        TempVcConfigSchema.parse({}),
      ),
      createTempVoiceChannel(
        fixture.services as any,
        fixture.guildId,
        fixture.member as any,
        TempVcConfigSchema.parse({}),
      ),
    ]);

    expect(fixture.create).toHaveBeenCalledTimes(1);
    expect(fixture.channels.size).toBe(1);
    expect(fixture.setChannel).toHaveBeenCalledTimes(1);
    expect([first, second].filter(Boolean)).toHaveLength(1);
  });

  it("honors a configured cooldown and blocks rapid recreation", async () => {
    const fixture = makeFixture("guild-cooldown", "user-cooldown");
    const config = TempVcConfigSchema.parse({ createCooldownMs: 2500 });
    fixture.redisKeys.set(
      `lumi:tempvc:create:${fixture.guildId}:${fixture.userId}`,
      Date.now() + 2500,
    );

    const result = await createTempVoiceChannel(
      fixture.services as any,
      fixture.guildId,
      fixture.member as any,
      config,
    );

    expect(result).toBeNull();
    expect(fixture.create).not.toHaveBeenCalled();
    expect(fixture.redis.set).toHaveBeenCalledWith(
      `lumi:tempvc:create:${fixture.guildId}:${fixture.userId}`,
      "1",
      "PX",
      2500,
      "NX",
    );
    expect(fixture.disconnect).toHaveBeenCalledTimes(1);
    expect(fixture.send).toHaveBeenCalledTimes(1);
    const card = JSON.stringify(fixture.send.mock.calls[0]![0]);
    expect(card).toContain("Slow down");
    expect(card).toContain("Try again in 3s.");
  });

  it("removes a stale database row when its channel no longer exists", async () => {
    const fixture = makeFixture("guild-stale", "user-stale");
    fixture.rows.set("stale-channel", {
      guildId: fixture.guildId,
      channelId: "stale-channel",
      ownerId: fixture.userId,
      expiresAt: null,
      createdAt: new Date(),
    });

    const result = await createTempVoiceChannel(
      fixture.services as any,
      fixture.guildId,
      fixture.member as any,
      TempVcConfigSchema.parse({}),
    );

    expect(result).not.toBeNull();
    expect(fixture.rows.has("stale-channel")).toBe(false);
    expect(fixture.rows.has(result!.id)).toBe(true);
    expect(fixture.create).toHaveBeenCalledTimes(1);
  });

  it("numbers {number} templates independently per template using the lowest free number", async () => {
    const fixture = makeFixture("guild-num", "user-num");
    (fixture.member.voice as any).channelId = "gen-duo";
    makeChannel(fixture.guild, "trio-1", "Trio 1", fixture.channels);
    fixture.rows.set("trio-1", {
      guildId: fixture.guildId,
      channelId: "trio-1",
      ownerId: "other-user",
      expiresAt: null,
      createdAt: new Date(),
    });

    const result = await createTempVoiceChannel(
      fixture.services as any,
      fixture.guildId,
      fixture.member as any,
      TempVcConfigSchema.parse({}),
      { channelId: "gen-duo", templateName: "Duo {number}" },
    );

    expect(result).not.toBeNull();
    expect(result!.name).toBe("Duo 1");
  });

  it("skips creation if member already left the generator channel", async () => {
    const fixture = makeFixture("guild-left-gen", "user-left-gen");
    (fixture.member.voice as any).channelId = null;

    const result = await createTempVoiceChannel(
      fixture.services as any,
      fixture.guildId,
      fixture.member as any,
      TempVcConfigSchema.parse({}),
      { channelId: "gen-duo", templateName: "Duo {number}" },
    );

    expect(result).toBeNull();
    expect(fixture.create).not.toHaveBeenCalled();
    expect(fixture.channels.size).toBe(0);
    expect(fixture.rows.size).toBe(0);
  });

  it("deletes the created channel if member disconnects during transfer", async () => {
    const fixture = makeFixture("guild-left-mid", "user-left-mid");
    (fixture.member.voice as any).channelId = "gen-duo";
    fixture.setChannel.mockImplementationOnce(async () => {
      (fixture.member.voice as any).channelId = null;
    });

    const result = await createTempVoiceChannel(
      fixture.services as any,
      fixture.guildId,
      fixture.member as any,
      TempVcConfigSchema.parse({}),
      { channelId: "gen-duo", templateName: "Duo {number}" },
    );

    expect(result).toBeNull();
    expect(fixture.create).toHaveBeenCalledTimes(1);
    expect(fixture.channels.size).toBe(0);
    expect(fixture.rows.size).toBe(0);
  });

  it("positions new channels according to generator hierarchy", async () => {
    const fixture = makeFixture("guild-pos", "user-pos");
    (fixture.member.voice as any).channelId = "gen-duo";

    const category = { id: "cat-1", type: 4 }; // ChannelType.GuildCategory
    fixture.channels.set("cat-1", category);

    const genDuo = {
      id: "gen-duo",
      name: "Duo",
      type: 2,
      parentId: "cat-1",
      position: 0,
    };
    const genTrio = {
      id: "gen-trio",
      name: "Trio",
      type: 2,
      parentId: "cat-1",
      position: 1,
    };
    const trio1 = {
      id: "trio-1",
      name: "Trio 1",
      type: 2,
      parentId: "cat-1",
      position: 2,
      members: new Map(),
      delete: vi.fn(async () => undefined),
      send: vi.fn(async () => ({ id: "p-1" })),
    };
    fixture.channels.set("gen-duo", genDuo);
    fixture.channels.set("gen-trio", genTrio);
    fixture.channels.set("trio-1", trio1);

    const config = TempVcConfigSchema.parse({
      categoryId: "cat-1",
      generators: [
        { channelId: "gen-duo", templateName: "Duo {number}" },
        { channelId: "gen-trio", templateName: "Trio {number}" },
      ],
    });

    await createTempVoiceChannel(
      fixture.services as any,
      fixture.guildId,
      fixture.member as any,
      config,
      { channelId: "gen-duo", templateName: "Duo {number}" },
    );

    expect(fixture.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Duo 1",
        position: 2,
      }),
    );
  });
});
