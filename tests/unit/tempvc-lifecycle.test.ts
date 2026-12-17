import { ChannelType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import tempvcModule from "../../modules/utility/tempvc/index.ts";
import {
  createTempVoiceChannel,
  deleteGuildTempChannels,
  reconcileGuildTempChannels,
  sweepExpiredTempChannels,
  TempVcConfigSchema,
  transferOwnership,
} from "../../modules/utility/tempvc/panel.ts";
import { handleVoiceStateChange } from "../../modules/utility/tempvc/voice.ts";
import { createCacheFacade } from "../../packages/db/src/cache.ts";
import { createUtilityHelpers } from "../../packages/db/src/community/utility.ts";
import { createInMemoryLockService } from "./fixtures/moduleLocks.ts";

interface Row {
  id: string;
  guildId: string;
  channelId: string;
  ownerId: string;
  panelMessageId: string | null;
  expiresAt: Date | null;
  createdAt: Date;
}

function matchesWhere(row: Row, where: Record<string, any> = {}): boolean {
  if (where.guildId && row.guildId !== where.guildId) return false;
  if (where.ownerId && row.ownerId !== where.ownerId) return false;
  if (where.id?.gt && row.id <= where.id.gt) return false;
  if (where.expiresAt) {
    if (!row.expiresAt) return false;
    if (
      where.expiresAt.lte &&
      row.expiresAt.getTime() > where.expiresAt.lte.getTime()
    ) {
      return false;
    }
  }
  return true;
}

function makePrismaMock(initial: Row[] = []) {
  const rows = new Map<string, Row>(initial.map((row) => [row.channelId, row]));

  const tempVcChannel = {
    findUnique: vi.fn(
      async ({ where }: any) => rows.get(where.channelId) ?? null,
    ),
    findMany: vi.fn(async ({ where, orderBy, take }: any = {}) => {
      let values = [...rows.values()].filter((row) => matchesWhere(row, where));
      if (orderBy?.createdAt === "desc") {
        values = values.sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        );
      }
      if (orderBy?.id === "asc") {
        values = values.sort((a, b) =>
          a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
        );
      }
      if (orderBy?.expiresAt === "asc") {
        values = values.sort(
          (a, b) =>
            (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0),
        );
      }
      return typeof take === "number" ? values.slice(0, take) : values;
    }),
    create: vi.fn(async ({ data }: any) => {
      const row: Row = {
        id: data.channelId,
        panelMessageId: null,
        createdAt: new Date(),
        ...data,
      };
      rows.set(row.channelId, row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const row = rows.get(where.channelId);
      if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
      Object.assign(row, data);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const row of rows.values()) {
        if (where.channelId && row.channelId !== where.channelId) continue;
        if (where.ownerId && row.ownerId !== where.ownerId) continue;
        Object.assign(row, data);
        count += 1;
      }
      return { count };
    }),
    delete: vi.fn(async ({ where }: any) => {
      const row = rows.get(where.channelId);
      if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
      rows.delete(where.channelId);
      return row;
    }),
    deleteMany: vi.fn(async ({ where }: any = {}) => {
      let count = 0;
      for (const [key, row] of rows.entries()) {
        if (!matchesWhere(row, where)) continue;
        rows.delete(key);
        count += 1;
      }
      return { count };
    }),
    count: vi.fn(async ({ where }: any = {}) => {
      return [...rows.values()].filter((row) => matchesWhere(row, where))
        .length;
    }),
  };

  const prisma: any = {
    tempVcChannel,
    $transaction: async (fn: (tx: { tempVcChannel: typeof tempVcChannel }) => Promise<unknown>) =>
      fn({ tempVcChannel }),
  };
  return { rows, prisma, tempVcChannel };
}

function makeGuildFixture(guildId: string) {
  const cached = new Map<string, any>();
  const remote = new Map<string, any>();
  let nextPanelId = 1;
  let guild: any;

  const createChannel = vi.fn(async (options: any) => {
    const channel = makeVoiceChannel(
      guild,
      `vc-${remote.size + 1}`,
      options.name,
      remote,
      () => `panel-${nextPanelId++}`,
    );
    cached.set(channel.id, channel);
    return channel;
  });

  const fetch = vi.fn(async (id?: string) => {
    if (id === undefined) return remote;
    return remote.get(id) ?? null;
  });

  guild = {
    id: guildId,
    maximumBitrate: 96000,
    roles: { everyone: { id: "everyone" } },
    channels: { cache: cached, create: createChannel, fetch },
  };

  return { guild, channels: cached, remote, createChannel, fetch };
}

function makeVoiceChannel(
  guild: any,
  id: string,
  name: string,
  channels: Map<string, any>,
  nextPanelId: () => string,
  members: Map<string, any> = new Map(),
) {
  const messages = new Map<string, any>();
  const overwrites = new Map<string, Record<string, unknown>>();
  const edits: string[] = [];

  const channel: any = {
    id,
    name,
    type: ChannelType.GuildVoice,
    guild,
    members,
    userLimit: 0,
    bitrate: 64000,
    permissionOverwrites: {
      cache: new Map([["everyone", { allow: new Set(), deny: new Set() }]]),
      edit: vi.fn(async (targetId: string, patch: Record<string, unknown>) => {
        overwrites.set(targetId, {
          ...(overwrites.get(targetId) ?? {}),
          ...patch,
        });
      }),
    },
    messages: {
      fetch: vi.fn(
        async (messageId: string) => messages.get(messageId) ?? null,
      ),
    },
    send: vi.fn(async () => {
      const id = nextPanelId();
      const message = {
        id,
        edit: vi.fn(async () => {
          edits.push(id);
        }),
      };
      messages.set(id, message);
      return message;
    }),
    delete: vi.fn(async () => {
      channels.delete(id);
      return channel;
    }),
    setBitrate: vi.fn(async () => undefined),
    setName: vi.fn(async () => undefined),
    setUserLimit: vi.fn(async () => undefined),
    overwrites,
    edits,
    messagesById: messages,
  };
  channels.set(id, channel);
  return channel;
}

function makeMember(id: string, displayName = "Tester") {
  const member: any = {
    id,
    displayName,
    user: { id, bot: false },
    guild: { id: "guild" },
    voice: {
      channel: null,
      channelId: null,
      setChannel: vi.fn(async (channel: any) => {
        member.voice.channel = channel;
        member.voice.channelId = channel?.id ?? null;
      }),
      disconnect: vi.fn(async () => undefined),
    },
    send: vi.fn(async () => undefined),
  };
  return member;
}

function makeEnv(options: {
  guildId: string;
  rows?: Row[];
  config?: Record<string, unknown>;
}) {
  const { guildId, rows = [], config = {} } = options;
  const fixture = makeGuildFixture(guildId);
  const prismaMock = makePrismaMock(rows);
  const cache = createCacheFacade(undefined);
  const utility = createUtilityHelpers({
    prisma: prismaMock.prisma,
    cache,
  } as any);

  const readConfig = vi.fn(async () => config);

  const services: any = {
    moduleName: "tempvc",
    modules: { isEnabled: vi.fn(() => true) },
    moduleConfig: { read: readConfig },
    config: { set: vi.fn(async () => undefined) },
    scheduler: { scopedName: (name: string) => `0:${name}` },
    client: { guilds: { cache: new Map([[guildId, fixture.guild]]) } },
    db: { utility, cache },
    locks: createInMemoryLockService(),
    observability: { logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } },
  };

  return { ...fixture, prismaMock, rows: prismaMock.rows, services };
}

function row(
  overrides: Partial<Row> & Pick<Row, "channelId" | "ownerId">,
): Row {
  return {
    id: overrides.channelId,
    guildId: "guild-1",
    panelMessageId: null,
    expiresAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

describe("handleVoiceStateChange expiration", () => {
  it("persists expiresAt when the emptied channel is missing from the channels cache", async () => {
    const guildId = "guild-uncached-leave";
    const env = makeEnv({
      guildId,
      rows: [row({ guildId, channelId: "vc-leave", ownerId: "owner-1" })],
      config: { emptyTimeoutMs: 60_000 },
    });
    const channel = makeVoiceChannel(
      env.guild,
      "vc-leave",
      "Lounge",
      env.remote,
      () => "panel-x",
    );
    expect(env.guild.channels.cache.has("vc-leave")).toBe(false);

    const leaver = makeMember("member-2");
    await handleVoiceStateChange(
      { channelId: "vc-leave", guild: env.guild, member: leaver } as any,
      { channelId: null, guild: env.guild, member: leaver } as any,
      env.services,
    );

    const stored = env.rows.get("vc-leave");
    expect(stored?.expiresAt).toBeInstanceOf(Date);
    const expiresAtMs = new Date(stored?.expiresAt ?? 0).getTime();
    expect(expiresAtMs).toBeGreaterThan(Date.now());
    expect(env.fetch).toHaveBeenCalledWith("vc-leave", undefined);
    expect(channel.delete).not.toHaveBeenCalled();
  });

  it("keeps the channel when the owner leaves while members remain", async () => {
    const guildId = "guild-owner-stays";
    const env = makeEnv({
      guildId,
      rows: [row({ guildId, channelId: "vc-owner", ownerId: "owner-1" })],
      config: { emptyTimeoutMs: 60_000 },
    });
    const members = new Map([["member-2", makeMember("member-2")]]);
    const channel = makeVoiceChannel(
      env.guild,
      "vc-owner",
      "Lounge",
      env.remote,
      () => "panel-owner",
      members,
    );

    const owner = makeMember("owner-1");
    await handleVoiceStateChange(
      { channelId: "vc-owner", guild: env.guild, member: owner } as any,
      { channelId: null, guild: env.guild, member: owner } as any,
      env.services,
    );

    expect(channel.delete).not.toHaveBeenCalled();
    expect(env.rows.get("vc-owner")?.expiresAt ?? null).toBeNull();
  });

  it("expires an owner-left channel only once it is empty", async () => {
    const guildId = "guild-owner-empty";
    const env = makeEnv({
      guildId,
      rows: [row({ guildId, channelId: "vc-owner-empty", ownerId: "owner-1" })],
      config: { emptyTimeoutMs: 60_000 },
    });
    const channel = makeVoiceChannel(
      env.guild,
      "vc-owner-empty",
      "Lounge",
      env.remote,
      () => "panel-empty",
    );

    const owner = makeMember("owner-1");
    await handleVoiceStateChange(
      { channelId: "vc-owner-empty", guild: env.guild, member: owner } as any,
      { channelId: null, guild: env.guild, member: owner } as any,
      env.services,
    );

    expect(channel.delete).not.toHaveBeenCalled();
    expect(env.rows.get("vc-owner-empty")?.expiresAt).toBeInstanceOf(Date);
  });

  it("drops the record when the channel no longer exists at all", async () => {
    const guildId = "guild-missing-leave";
    const env = makeEnv({
      guildId,
      rows: [row({ guildId, channelId: "vc-gone", ownerId: "owner-1" })],
    });

    const leaver = makeMember("member-2");
    await handleVoiceStateChange(
      { channelId: "vc-gone", guild: env.guild, member: leaver } as any,
      { channelId: null, guild: env.guild, member: leaver } as any,
      env.services,
    );

    expect(env.rows.has("vc-gone")).toBe(false);
  });
});

describe("sweepExpiredTempChannels", () => {
  it("does not delete an occupied channel that is absent from the cache", async () => {
    const guildId = "guild-sweep-occupied";
    const env = makeEnv({
      guildId,
      rows: [
        row({
          guildId,
          channelId: "vc-occupied",
          ownerId: "owner-1",
          expiresAt: new Date(Date.now() - 60_000),
        }),
      ],
    });
    const channel = makeVoiceChannel(
      env.guild,
      "vc-occupied",
      "Busy",
      env.remote,
      () => "panel-y",
      new Map([["member-1", makeMember("member-1")]]),
    );
    expect(env.guild.channels.cache.has("vc-occupied")).toBe(false);

    await sweepExpiredTempChannels(env.services);

    expect(env.rows.has("vc-occupied")).toBe(true);
    expect(channel.delete).not.toHaveBeenCalled();
  });

  it("leaves rows of guilds this replica does not host untouched", async () => {
    const guildId = "guild-sweep-local";
    const env = makeEnv({
      guildId,
      rows: [
        row({
          guildId: "guild-remote",
          channelId: "vc-remote",
          ownerId: "owner-1",
          expiresAt: new Date(Date.now() - 60_000),
        }),
      ],
    });

    await sweepExpiredTempChannels(env.services);

    expect(env.rows.has("vc-remote")).toBe(true);
  });

  it("deletes an expired empty channel that is absent from the cache", async () => {
    const guildId = "guild-sweep-empty";
    const env = makeEnv({
      guildId,
      rows: [
        row({
          guildId,
          channelId: "vc-empty",
          ownerId: "owner-1",
          expiresAt: new Date(Date.now() - 60_000),
        }),
      ],
    });
    const channel = makeVoiceChannel(
      env.guild,
      "vc-empty",
      "Empty",
      env.remote,
      () => "panel-z",
    );
    expect(env.guild.channels.cache.has("vc-empty")).toBe(false);

    await sweepExpiredTempChannels(env.services);

    expect(env.rows.has("vc-empty")).toBe(false);
    expect(channel.delete).toHaveBeenCalledTimes(1);
  });
});

describe("transferOwnership", () => {
  it("leaves exactly one owner in the database and in overwrites under concurrent claims", async () => {
    const guildId = "guild-claim-race";
    const env = makeEnv({
      guildId,
      rows: [row({ guildId, channelId: "vc-race", ownerId: "owner-old" })],
    });
    const channel = makeVoiceChannel(
      env.guild,
      "vc-race",
      "Race",
      env.remote,
      () => "panel-r",
      new Map([
        ["member-a", makeMember("member-a")],
        ["member-b", makeMember("member-b")],
      ]),
    );

    const [first, second] = await Promise.all([
      transferOwnership(
        env.services,
        guildId,
        channel.id,
        "owner-old",
        "member-a",
        {
          requireOwnerAbsent: true,
          requireTargetPresent: true,
        },
      ),
      transferOwnership(
        env.services,
        guildId,
        channel.id,
        "owner-old",
        "member-b",
        {
          requireOwnerAbsent: true,
          requireTargetPresent: true,
        },
      ),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter((outcome) => outcome === "ok")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === "busy")).toHaveLength(1);

    const storedOwner = env.rows.get("vc-race")?.ownerId;
    expect(["member-a", "member-b"]).toContain(storedOwner);

    const claimants: Array<[string, string]> = [
      ["member-a", "member-b"],
      ["member-b", "member-a"],
    ];
    const winner = storedOwner as string;
    const loser = claimants.find(([candidate]) => candidate !== winner)![0];

    expect(channel.overwrites.get(winner)?.ManageChannels).toBe(true);
    expect(channel.overwrites.get(loser)?.ManageChannels).not.toBe(true);
    expect(channel.overwrites.get("owner-old")?.ManageChannels).toBeNull();
  });

  it("rejects a stale expected owner instead of granting a second owner", async () => {
    const guildId = "guild-claim-stale";
    const env = makeEnv({
      guildId,
      rows: [row({ guildId, channelId: "vc-stale", ownerId: "owner-new" })],
    });
    const channel = makeVoiceChannel(
      env.guild,
      "vc-stale",
      "Stale",
      env.remote,
      () => "panel-s",
      new Map([["member-a", makeMember("member-a")]]),
    );

    const outcome = await transferOwnership(
      env.services,
      guildId,
      channel.id,
      "owner-old",
      "member-a",
      { requireTargetPresent: true },
    );

    expect(outcome).toBe("conflict");
    expect(env.rows.get("vc-stale")?.ownerId).toBe("owner-new");
    expect(channel.overwrites.get("member-a")?.ManageChannels).not.toBe(true);
  });
});

describe("channel cap", () => {
  it("sends a warning card instead of silently returning null", async () => {
    const guildId = "guild-cap";
    const env = makeEnv({
      guildId,
      rows: [row({ guildId, channelId: "vc-existing", ownerId: "owner-1" })],
    });
    const member = makeMember("member-cap", "Cap");
    member.guild = env.guild;

    const channel = await createTempVoiceChannel(
      env.services,
      guildId,
      member,
      TempVcConfigSchema.parse({ maxChannels: 1, createCooldownMs: 0 }),
    );

    expect(channel).toBeNull();
    expect(env.createChannel).not.toHaveBeenCalled();
    expect(member.send).toHaveBeenCalledTimes(1);
    const card = JSON.stringify(member.send.mock.calls[0]?.[0]);
    expect(card).toContain("Channel limit reached");
  });

  it("sends a warning card when channel creation is rejected", async () => {
    const guildId = "guild-create-fail";
    const env = makeEnv({ guildId, config: { emptyTimeoutMs: 60_000 } });
    env.createChannel.mockRejectedValueOnce(new Error("Missing Permissions"));
    const member = makeMember("member-create", "Create");
    member.guild = env.guild;

    const channel = await createTempVoiceChannel(
      env.services,
      guildId,
      member,
      TempVcConfigSchema.parse({ createCooldownMs: 0 }),
    );

    expect(channel).toBeNull();
    expect(markerOf(member.send)).toContain("Channel not created");
  });
});

function markerOf(send: { mock: { calls: unknown[][] } }): string {
  return JSON.stringify(send.mock.calls[0]?.[0]);
}

describe("panel message reuse", () => {
  it("stores the posted panel id and edits it after a member leaves", async () => {
    const guildId = "guild-panel";
    const env = makeEnv({ guildId, config: { emptyTimeoutMs: 60_000 } });
    const owner = makeMember("owner-panel", "Owner");
    owner.guild = env.guild;

    const channel = await createTempVoiceChannel(
      env.services,
      guildId,
      owner,
      TempVcConfigSchema.parse({ createCooldownMs: 0 }),
    );
    expect(channel).not.toBeNull();

    const created = channel as any;
    const stored = env.rows.get(created.id);
    expect(stored?.panelMessageId).toBe("panel-1");
    expect(created.send).toHaveBeenCalledTimes(1);

    const leaver = makeMember("member-panel-leave");
    await handleVoiceStateChange(
      { channelId: channel!.id, guild: env.guild, member: leaver } as any,
      { channelId: null, guild: env.guild, member: leaver } as any,
      env.services,
    );

    expect(created.send).toHaveBeenCalledTimes(1);
    expect(created.messages.fetch).toHaveBeenCalledWith("panel-1");
    expect(created.edits).toContain("panel-1");
  });
});

describe("reconcile", () => {
  it("drops rows whose channel is gone and heals empty channels without an expiry", async () => {
    const guildId = "guild-reconcile";
    const env = makeEnv({
      guildId,
      rows: [
        row({ guildId, channelId: "vc-gone", ownerId: "owner-1" }),
        row({ guildId, channelId: "vc-idle", ownerId: "owner-2" }),
        row({ guildId, channelId: "vc-busy", ownerId: "owner-3" }),
      ],
    });
    makeVoiceChannel(env.guild, "vc-idle", "Idle", env.remote, () => "panel-i");
    const busy = makeVoiceChannel(
      env.guild,
      "vc-busy",
      "Busy",
      env.remote,
      () => "panel-b",
      new Map([["member-1", makeMember("member-1")]]),
    );

    const summary = await reconcileGuildTempChannels(
      env.services,
      guildId,
      TempVcConfigSchema.parse({ emptyTimeoutMs: 30_000 }),
    );

    expect(summary.checked).toBe(3);
    expect(summary.removed).toBe(1);
    expect(summary.healed).toBe(1);
    expect(env.rows.has("vc-gone")).toBe(false);
    expect(env.rows.get("vc-idle")?.expiresAt).toBeInstanceOf(Date);
    expect(env.rows.get("vc-busy")?.expiresAt).toBeNull();
    expect(busy.delete).not.toHaveBeenCalled();
  });

  it("registers the hourly reconcile task and the guildDelete cleanup listener", () => {
    expect(tempvcModule.tasks.map((task) => task.name)).toContain(
      "tempvc-reconcile",
    );
    const reconcileTask = tempvcModule.tasks.find(
      (task) => task.name === "tempvc-reconcile",
    );
    expect(reconcileTask?.cron).toBe("0 * * * *");
    expect(
      tempvcModule.listeners.some(
        (listener) => listener.event === "guildDelete",
      ),
    ).toBe(true);
  });

  it("clears every row for a guild on guild delete", async () => {
    const guildId = "guild-delete";
    const env = makeEnv({
      guildId,
      rows: [
        row({ guildId, channelId: "vc-1", ownerId: "owner-1" }),
        row({ guildId, channelId: "vc-2", ownerId: "owner-2" }),
        row({ guildId: "guild-other", channelId: "vc-3", ownerId: "owner-3" }),
      ],
    });

    const removed = await deleteGuildTempChannels(env.services, guildId);

    expect(removed).toBe(2);
    expect(env.rows.has("vc-1")).toBe(false);
    expect(env.rows.has("vc-2")).toBe(false);
    expect(env.rows.has("vc-3")).toBe(true);
  });
});
