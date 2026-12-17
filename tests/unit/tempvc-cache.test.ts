import { ChannelType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { TempVcIds } from "../../modules/utility/tempvc/ids.ts";
import { handleTempVcInteraction } from "../../modules/utility/tempvc/interactions.ts";
import {
  createTempVoiceChannel,
  TempVcConfigSchema,
} from "../../modules/utility/tempvc/panel.ts";
import { configPanelCard } from "../../modules/utility/tempvc/ui-admin.ts";
import { handleVoiceStateChange } from "../../modules/utility/tempvc/voice.ts";
import {
  createCacheFacade,
  createTieredRecordCache,
} from "../../packages/db/src/cache.ts";
import { createUtilityHelpers } from "../../packages/db/src/community/utility.ts";
import { createInMemoryLockService } from "./fixtures/moduleLocks.ts";

function makeRedisMock(store = new Map<string, string>()) {
  return {
    store,
    client: {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
        if (args.includes("NX") && store.has(key)) return null;
        store.set(key, value);
        return "OK";
      }),
      del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
      eval: vi.fn(
        async (_script: string, _numKeys: number, key: string, arg: string) => {
          if (store.get(key) === arg) {
            store.delete(key);
            return 1;
          }
          return 0;
        },
      ),
    } as any,
  };
}

function makePrismaMock(initialRows: Record<string, any> = {}) {
  const rows = new Map<string, any>(Object.entries(initialRows));

  const makeP2025 = () =>
    Object.assign(new Error("Record not found"), { code: "P2025" });

  const tempVcChannel = {
    findUnique: vi.fn(
      async ({ where }: any) => rows.get(where.channelId) ?? null,
    ),
    findMany: vi.fn(async ({ where, orderBy }: any = {}) => {
      let values = [...rows.values()].filter(
        (row) =>
          (!where?.guildId || row.guildId === where.guildId) &&
          (!where?.ownerId || row.ownerId === where.ownerId),
      );
      if (orderBy?.createdAt === "desc") {
        values = values.sort(
          (a, b) =>
            new Date(b.createdAt ?? 0).getTime() -
            new Date(a.createdAt ?? 0).getTime(),
        );
      }
      return values;
    }),
    create: vi.fn(async ({ data }: any) => {
      const row = { ...data, createdAt: new Date() };
      rows.set(row.channelId, row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const row = rows.get(where.channelId);
      if (!row) throw makeP2025();
      Object.assign(row, data);
      return { ...row };
    }),
    delete: vi.fn(async ({ where }: any) => {
      const row = rows.get(where.channelId);
      if (!row) throw makeP2025();
      rows.delete(where.channelId);
      return row;
    }),
    deleteMany: vi.fn(async ({ where }: any = {}) => {
      let count = 0;
      for (const [id, row] of rows.entries()) {
        if (
          (!where?.guildId || row.guildId === where.guildId) &&
          (!where?.ownerId || row.ownerId === where.ownerId)
        ) {
          rows.delete(id);
          count += 1;
        }
      }
      return { count };
    }),
    count: vi.fn(async ({ where }: any = {}) => {
      return [...rows.values()].filter(
        (row) =>
          (!where?.guildId || row.guildId === where.guildId) &&
          (!where?.ownerId || row.ownerId === where.ownerId),
      ).length;
    }),
  };

  const prisma: any = {
    tempVcChannel,
    $transaction: async (fn: (tx: { tempVcChannel: typeof tempVcChannel }) => Promise<unknown>) =>
      fn({ tempVcChannel }),
  };

  return {
    rows,
    prisma,
    tempVcChannel,
  };
}

function makeVoiceChannel(
  guild: any,
  id: string,
  name: string,
  channels: Map<string, any>,
  options: {
    userLimit?: number;
    bitrate?: number;
    members?: Map<string, any>;
  } = {},
) {
  const channel: any = {
    id,
    name,
    type: ChannelType.GuildVoice,
    guild,
    members: options.members ?? new Map(),
    userLimit: options.userLimit ?? 0,
    bitrate: options.bitrate ?? 64000,
    permissionOverwrites: {
      cache: new Map([["everyone", { allow: new Set(), deny: new Set() }]]),
      edit: vi.fn(async () => undefined),
    },
    setBitrate: vi.fn(async (bitrate: number) => {
      channel.bitrate = bitrate;
    }),
    send: vi.fn(async () => undefined),
    delete: vi.fn(async () => {
      channels.delete(id);
      return channel;
    }),
  };
  channels.set(id, channel);
  return channel;
}

function makeModuleServices(options: {
  guildId: string;
  config?: Record<string, unknown>;
  enabled?: boolean;
  initialRows?: Record<string, any>;
}) {
  const { guildId, config = {}, enabled = true, initialRows = {} } = options;
  const redisMock = makeRedisMock();
  const cache = createCacheFacade(redisMock.client);
  const prismaMock = makePrismaMock(initialRows);
  const utility = createUtilityHelpers({
    prisma: prismaMock.prisma,
    cache,
  } as any);

  const channels = new Map<string, any>();
  let nextChannelId = 1;
  let guild: any;

  const createChannel = vi.fn(async (opts: any) =>
    makeVoiceChannel(guild, `vc-${nextChannelId++}`, opts.name, channels, {
      userLimit: opts.userLimit ?? 0,
      bitrate: opts.bitrate ?? 64000,
    }),
  );
  const fetchChannel = vi.fn(async (id: string) => channels.get(id) ?? null);

  guild = {
    id: guildId,
    maximumBitrate: 96000,
    roles: { everyone: { id: "everyone" } },
    channels: { cache: channels, create: createChannel, fetch: fetchChannel },
  };

  const guildsCache = new Map([[guildId, guild]]);
  const moduleConfigRead = vi.fn(async () => config);

  const services: any = {
    moduleName: "tempvc",
    modules: { isEnabled: vi.fn(() => enabled) },
    moduleConfig: { read: moduleConfigRead },
    config: { set: vi.fn(async () => undefined) },
    client: { guilds: { cache: guildsCache } },
    db: { utility, cache },
    locks: createInMemoryLockService(),
    observability: { logger: { warn: vi.fn(), error: vi.fn() } },
  };

  return {
    services,
    guild,
    channels,
    createChannel,
    moduleConfigRead,
    tempVcChannel: prismaMock.tempVcChannel,
    rows: prismaMock.rows,
    redisMock,
    utility,
  };
}

function makeMember(id: string, displayName = "Alex") {
  const member: any = {
    id,
    displayName,
    user: { id, bot: false },
    voice: {
      channel: null,
      setChannel: vi.fn(async (ch: any) => {
        member.voice.channel = ch;
      }),
    },
    send: vi.fn(async () => undefined),
  };
  return member;
}

describe("createTieredRecordCache + createUtilityHelpers().tempvc", () => {
  it("serves L1 cache hits with 0 DB and 0 Redis calls", async () => {
    const redisMock = makeRedisMock();
    const cache = createCacheFacade(redisMock.client);
    const prismaMock = makePrismaMock({
      "ch-1": {
        guildId: "g-1",
        channelId: "ch-1",
        ownerId: "u-1",
        expiresAt: null,
      },
    });
    const utility = createUtilityHelpers({
      prisma: prismaMock.prisma,
      cache,
    } as any);

    const first = await utility.tempvc.findChannel("ch-1");
    expect(first).toEqual({
      guildId: "g-1",
      channelId: "ch-1",
      ownerId: "u-1",
      expiresAt: null,
    });
    expect(prismaMock.tempVcChannel.findUnique).toHaveBeenCalledTimes(1);

    prismaMock.tempVcChannel.findUnique.mockClear();
    redisMock.client.get.mockClear();

    const second = await utility.tempvc.findChannel("ch-1");
    expect(second).toEqual(first);
    expect(prismaMock.tempVcChannel.findUnique).not.toHaveBeenCalled();
    expect(redisMock.client.get).not.toHaveBeenCalled();
  });

  it("hits Redis L2 on cold L1 without querying the database", async () => {
    const redisMock = makeRedisMock();
    const cache = createCacheFacade(redisMock.client);
    const prismaMock = makePrismaMock({
      "ch-l2": {
        guildId: "g-1",
        channelId: "ch-l2",
        ownerId: "u-2",
        expiresAt: null,
      },
    });

    const warmUtility = createUtilityHelpers({
      prisma: prismaMock.prisma,
      cache,
    } as any);
    await warmUtility.tempvc.findChannel("ch-l2");
    expect(prismaMock.tempVcChannel.findUnique).toHaveBeenCalledTimes(1);

    prismaMock.tempVcChannel.findUnique.mockClear();
    redisMock.client.get.mockClear();

    const coldUtility = createUtilityHelpers({
      prisma: prismaMock.prisma,
      cache,
    } as any);
    const hit = await coldUtility.tempvc.findChannel("ch-l2");
    expect(hit).toEqual({
      guildId: "g-1",
      channelId: "ch-l2",
      ownerId: "u-2",
      expiresAt: null,
    });
    expect(redisMock.client.get).toHaveBeenCalledTimes(1);
    expect(prismaMock.tempVcChannel.findUnique).not.toHaveBeenCalled();

    redisMock.client.get.mockClear();
    await coldUtility.tempvc.findChannel("ch-l2");
    expect(redisMock.client.get).not.toHaveBeenCalled();
  });

  it("negatively caches non-temp channels in L1 and Redis L2", async () => {
    const redisMock = makeRedisMock();
    const cache = createCacheFacade(redisMock.client);
    const prismaMock = makePrismaMock();

    const firstHelper = createUtilityHelpers({
      prisma: prismaMock.prisma,
      cache,
    } as any);

    expect(await firstHelper.tempvc.findChannel("regular-ch")).toBeNull();
    expect(prismaMock.tempVcChannel.findUnique).toHaveBeenCalledTimes(1);

    prismaMock.tempVcChannel.findUnique.mockClear();
    redisMock.client.get.mockClear();

    expect(await firstHelper.tempvc.findChannel("regular-ch")).toBeNull();
    expect(prismaMock.tempVcChannel.findUnique).not.toHaveBeenCalled();
    expect(redisMock.client.get).not.toHaveBeenCalled();

    const coldHelper = createUtilityHelpers({
      prisma: prismaMock.prisma,
      cache,
    } as any);
    expect(await coldHelper.tempvc.findChannel("regular-ch")).toBeNull();
    expect(redisMock.client.get).toHaveBeenCalledTimes(1);
    expect(prismaMock.tempVcChannel.findUnique).not.toHaveBeenCalled();
  });

  it("coalesces concurrent findChannel calls with singleflight", async () => {
    const redisMock = makeRedisMock();
    const cache = createCacheFacade(redisMock.client);
    let resolveDb!: (value: any) => void;
    const dbPromise = new Promise((resolve) => {
      resolveDb = resolve;
    });
    const findUnique = vi.fn(() => dbPromise);
    const utility = createUtilityHelpers({
      prisma: { tempVcChannel: { findUnique } } as any,
      cache,
    } as any);

    const pending = Promise.all([
      utility.tempvc.findChannel("sf-ch"),
      utility.tempvc.findChannel("sf-ch"),
      utility.tempvc.findChannel("sf-ch"),
    ]);

    resolveDb({
      guildId: "g-1",
      channelId: "sf-ch",
      ownerId: "u-9",
      expiresAt: null,
    });

    const results = await pending;
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(3);
    for (const item of results) {
      expect(item).toEqual({
        guildId: "g-1",
        channelId: "sf-ch",
        ownerId: "u-9",
        expiresAt: null,
      });
    }
  });

  it("writes through on create, update, delete, and deleteByOwner", async () => {
    const redisMock = makeRedisMock();
    const cache = createCacheFacade(redisMock.client);
    const prismaMock = makePrismaMock();
    const utility = createUtilityHelpers({
      prisma: prismaMock.prisma,
      cache,
    } as any);

    const expiresAt = new Date("2026-12-01T00:00:00.000Z");
    const created = await utility.tempvc.create({
      guildId: "g-1",
      channelId: "ch-wt-1",
      ownerId: "owner-1",
      expiresAt,
    });
    expect(created).toBe(true);

    await utility.tempvc.create({
      guildId: "g-1",
      channelId: "ch-wt-2",
      ownerId: "owner-1",
      expiresAt: null,
    });

    prismaMock.tempVcChannel.findUnique.mockClear();
    expect(await utility.tempvc.findChannel("ch-wt-1")).toEqual({
      guildId: "g-1",
      channelId: "ch-wt-1",
      ownerId: "owner-1",
      expiresAt,
    });
    expect(prismaMock.tempVcChannel.findUnique).not.toHaveBeenCalled();

    const updated = await utility.tempvc.update("ch-wt-1", { expiresAt: null });
    expect(updated).toBe(true);
    expect(await utility.tempvc.findChannel("ch-wt-1")).toEqual({
      guildId: "g-1",
      channelId: "ch-wt-1",
      ownerId: "owner-1",
      expiresAt: null,
    });
    expect(prismaMock.tempVcChannel.findUnique).not.toHaveBeenCalled();

    await utility.tempvc.delete("ch-wt-1");
    expect(await utility.tempvc.findChannel("ch-wt-1")).toBeNull();
    expect(prismaMock.tempVcChannel.findUnique).not.toHaveBeenCalled();

    const deletedCount = await utility.tempvc.deleteByOwner("g-1", "owner-1");
    expect(deletedCount).toEqual({ count: 1 });
    expect(await utility.tempvc.findChannel("ch-wt-2")).toBeNull();
    expect(prismaMock.tempVcChannel.findUnique).not.toHaveBeenCalled();
  });

  it("evicts oldest L1 entry when maxEntries is exceeded in createTieredRecordCache", async () => {
    const cache = createCacheFacade(undefined);
    const tiered = createTieredRecordCache<string>(cache, {
      prefix: "test:tiered:",
      positiveTtlMs: 60_000,
      negativeTtlMs: 30_000,
      maxEntries: 2,
    });

    const loaderA = vi.fn(async () => "A");
    const loaderB = vi.fn(async () => "B");
    const loaderC = vi.fn(async () => "C");

    expect(await tiered.getOrLoad("a", loaderA)).toBe("A");
    expect(await tiered.getOrLoad("b", loaderB)).toBe("B");
    expect(await tiered.getOrLoad("c", loaderC)).toBe("C");

    expect(await tiered.getOrLoad("b", loaderB)).toBe("B");
    expect(loaderB).toHaveBeenCalledTimes(1);

    expect(await tiered.getOrLoad("a", loaderA)).toBe("A");
    expect(loaderA).toHaveBeenCalledTimes(2);
  });
});

describe("handleVoiceStateChange", () => {
  it("exits early when oldState.channelId === newState.channelId with 0 config/DB calls", async () => {
    const env = makeModuleServices({ guildId: "g-early" });
    const state = {
      channelId: "same-ch",
      guild: env.guild,
      member: makeMember("u-1"),
    } as any;

    await handleVoiceStateChange(state, state, env.services);

    expect(env.moduleConfigRead).not.toHaveBeenCalled();
    expect(env.tempVcChannel.findUnique).not.toHaveBeenCalled();
  });

  it("skips redundant updateTempRecord when joinedRecord.expiresAt is already null", async () => {
    const env = makeModuleServices({
      guildId: "g-skip",
      initialRows: {
        "temp-null": {
          guildId: "g-skip",
          channelId: "temp-null",
          ownerId: "owner-1",
          expiresAt: null,
        },
        "temp-exp": {
          guildId: "g-skip",
          channelId: "temp-exp",
          ownerId: "owner-1",
          expiresAt: new Date(Date.now() + 30_000),
        },
      },
    });

    const member = makeMember("joiner-1");
    await handleVoiceStateChange(
      { channelId: null, guild: env.guild, member } as any,
      { channelId: "temp-null", guild: env.guild, member } as any,
      env.services,
    );
    expect(env.tempVcChannel.update).not.toHaveBeenCalled();

    await handleVoiceStateChange(
      { channelId: null, guild: env.guild, member } as any,
      { channelId: "temp-exp", guild: env.guild, member } as any,
      env.services,
    );
    expect(env.tempVcChannel.update).toHaveBeenCalledTimes(1);
    expect(env.tempVcChannel.update).toHaveBeenCalledWith({
      where: { channelId: "temp-exp" },
      data: { expiresAt: null },
    });
  });

  it("creates temp channel from O(1) generator lookup without querying findChannel for the generator", async () => {
    const env = makeModuleServices({
      guildId: "g-gen",
      config: {
        generators: [
          {
            channelId: "111111111111111111",
            templateName: "Squad {user}",
            userLimit: 4,
          },
        ],
      },
    });
    const member = makeMember("u-gen", "Nova");
    (member.voice as any).channelId = "111111111111111111";

    await handleVoiceStateChange(
      { channelId: null, guild: env.guild, member } as any,
      { channelId: "111111111111111111", guild: env.guild, member } as any,
      env.services,
    );

    expect(env.tempVcChannel.findUnique).not.toHaveBeenCalled();
    expect(env.createChannel).toHaveBeenCalledTimes(1);
    expect(env.createChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Squad Nova",
        userLimit: 4,
      }),
    );
  });
});

describe("createTempVoiceChannel", () => {
  it("allows creating up to maxPerUser > 1 channels before redirecting", async () => {
    const env = makeModuleServices({ guildId: "g-multi" });
    const member = makeMember("u-multi", "Sam");
    const config = TempVcConfigSchema.parse({
      maxPerUser: 2,
      createCooldownMs: 0,
    });

    const first = await createTempVoiceChannel(
      env.services,
      "g-multi",
      member,
      config,
    );
    const second = await createTempVoiceChannel(
      env.services,
      "g-multi",
      member,
      config,
    );

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first?.id).not.toBe(second?.id);
    expect(env.createChannel).toHaveBeenCalledTimes(2);

    member.voice.setChannel.mockClear();
    const third = await createTempVoiceChannel(
      env.services,
      "g-multi",
      member,
      config,
    );

    expect(env.createChannel).toHaveBeenCalledTimes(2);
    expect([first?.id, second?.id]).toContain(third?.id);
    expect(member.voice.setChannel).toHaveBeenCalledTimes(1);
  });

  it("does not set @everyone overwrites on creation", async () => {
    const env = makeModuleServices({ guildId: "g-perms" });
    const member = makeMember("u-perms", "Taylor");
    const config = TempVcConfigSchema.parse({});

    await createTempVoiceChannel(env.services, "g-perms", member, config);

    expect(env.createChannel).toHaveBeenCalledTimes(1);
    const createOpts = env.createChannel.mock.calls[0]?.[0];
    expect(createOpts.permissionOverwrites).toHaveLength(1);
    expect(createOpts.permissionOverwrites[0].id).toBe(member.id);
    expect(
      createOpts.permissionOverwrites.some(
        (ow: { id: string }) => ow.id === env.guild.roles.everyone.id,
      ),
    ).toBe(false);
  });
});

describe("handleTempVcInteraction & configPanelCard", () => {
  function makeComponentInteraction(
    guildId: string,
    userId: string,
    customId: string,
    values?: string[],
  ) {
    const interaction: any = {
      guildId,
      customId,
      user: { id: userId },
      values,
      deferred: false,
      replied: false,
      isMessageComponent: () => true,
      isModalSubmit: () => false,
      isFromMessage: () => true,
      isRepliable: () => true,
      update: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
      showModal: vi.fn(async () => undefined),
    };
    return interaction;
  }

  function setupManagedChannel(guildId = "g-ui", channelId = "vc-100") {
    const env = makeModuleServices({
      guildId,
      initialRows: {
        [channelId]: {
          guildId,
          channelId,
          ownerId: "owner-1",
          expiresAt: null,
        },
      },
    });
    const channel = makeVoiceChannel(
      env.guild,
      channelId,
      "Lounge",
      env.channels,
      { userLimit: 5, bitrate: 64000 },
    );
    return { ...env, channel, channelId, guildId };
  }

  it("handles lockToggle, hideToggle, renameBtn, and limitBtn quick actions", async () => {
    const ctx = setupManagedChannel();

    const lockIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.lockToggle(ctx.channelId),
    );
    expect(await handleTempVcInteraction(lockIx, ctx.services)).toBe(true);
    expect(ctx.channel.permissionOverwrites.edit).toHaveBeenCalledWith(
      "everyone",
      { Connect: false },
    );
    expect(lockIx.update).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(lockIx.update.mock.calls[0]?.[0])).toContain(
      "Channel locked.",
    );

    const hideIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.hideToggle(ctx.channelId),
    );
    expect(await handleTempVcInteraction(hideIx, ctx.services)).toBe(true);
    expect(ctx.channel.permissionOverwrites.edit).toHaveBeenCalledWith(
      "everyone",
      { ViewChannel: false },
    );
    expect(hideIx.update).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(hideIx.update.mock.calls[0]?.[0])).toContain(
      "Channel hidden.",
    );

    const renameIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.renameBtn(ctx.channelId),
    );
    expect(await handleTempVcInteraction(renameIx, ctx.services)).toBe(true);
    expect(renameIx.showModal).toHaveBeenCalledTimes(1);

    const limitIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.limitBtn(ctx.channelId),
    );
    expect(await handleTempVcInteraction(limitIx, ctx.services)).toBe(true);
    expect(limitIx.showModal).toHaveBeenCalledTimes(1);
  });

  it("handles bitrate panel menu and bitratePick selection", async () => {
    const ctx = setupManagedChannel();

    const bitrateMenuIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.panel(ctx.channelId),
      ["bitrate"],
    );
    expect(await handleTempVcInteraction(bitrateMenuIx, ctx.services)).toBe(
      true,
    );
    expect(bitrateMenuIx.update).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(bitrateMenuIx.update.mock.calls[0]?.[0])).toContain(
      TempVcIds.bitratePick(ctx.channelId),
    );

    const bitratePickIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.bitratePick(ctx.channelId),
      ["64000"],
    );
    expect(await handleTempVcInteraction(bitratePickIx, ctx.services)).toBe(
      true,
    );
    expect(ctx.channel.setBitrate).toHaveBeenCalledWith(64000);
    expect(bitratePickIx.update).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(bitratePickIx.update.mock.calls[0]?.[0])).toContain(
      "Bitrate set to 64 kbps.",
    );

    const badBitrateIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.bitratePick(ctx.channelId),
      ["4000"],
    );
    expect(await handleTempVcInteraction(badBitrateIx, ctx.services)).toBe(
      true,
    );
    expect(badBitrateIx.reply).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(badBitrateIx.reply.mock.calls[0]?.[0])).toContain(
      "Invalid bitrate",
    );
  });

  it("returns an error card without false success when Discord API mutation rejects", async () => {
    const ctx = setupManagedChannel();
    ctx.channel.permissionOverwrites.edit.mockRejectedValueOnce(
      new Error("Missing Permissions"),
    );

    const lockIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.lockToggle(ctx.channelId),
    );
    expect(await handleTempVcInteraction(lockIx, ctx.services)).toBe(true);
    expect(lockIx.update).not.toHaveBeenCalled();
    expect(lockIx.reply).toHaveBeenCalledTimes(1);
    const lockReply = JSON.stringify(lockIx.reply.mock.calls[0]?.[0]);
    expect(lockReply).toContain("Action failed");
    expect(lockReply).toContain("Could not lock the channel.");
    expect(lockReply).not.toContain("Channel locked.");

    ctx.channel.setBitrate.mockRejectedValueOnce(new Error("Rate limited"));
    const bitrateIx = makeComponentInteraction(
      ctx.guildId,
      "owner-1",
      TempVcIds.bitratePick(ctx.channelId),
      ["64000"],
    );
    expect(await handleTempVcInteraction(bitrateIx, ctx.services)).toBe(true);
    expect(bitrateIx.update).not.toHaveBeenCalled();
    expect(bitrateIx.reply).toHaveBeenCalledTimes(1);
    const bitrateReply = JSON.stringify(bitrateIx.reply.mock.calls[0]?.[0]);
    expect(bitrateReply).toContain("Action failed");
    expect(bitrateReply).toContain("Could not update the channel bitrate.");
  });

  it("renders createCooldownMs in configPanelCard", () => {
    const config = TempVcConfigSchema.parse({ createCooldownMs: 15_000 });
    const card = configPanelCard(config);
    expect(JSON.stringify(card)).toContain("**Create cooldown**: 15s");
  });
});
