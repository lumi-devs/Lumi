import { beforeEach, describe, expect, it, vi } from "vitest";
import { economyRpcRoutes } from "../../modules/community/economy/rpc.ts";
import {
  AdminId,
  BotId,
  callRoute,
  fakeGuild,
  fakeMember,
  findRoute,
  GuildId,
  MemberId,
  OtherGuildId,
  rpcServices,
} from "./fixtures/rpc.js";

const StatePath = "/api/v1/guilds/:guildId/economy/state";
const LeaderboardPath = "/api/v1/guilds/:guildId/economy/leaderboard";
const AdjustPath = "/api/v1/guilds/:guildId/economy/adjust";

function services(options: {
  allow?: boolean;
  economy?: Record<string, unknown>;
} = {}) {
  const guild = fakeGuild({
    members: [
      fakeMember(AdminId, { permissions: true }),
      fakeMember(MemberId, { roleIds: [] }),
      fakeMember(BotId, { bot: true }),
    ],
  });
  return rpcServices({
    guilds: [guild],
    permit: () => options.allow ?? true,
  });
}

function withEconomy(
  base: ReturnType<typeof services>,
  economy: Record<string, unknown>,
) {
  return { ...base, db: { ...base.db, economy } } as typeof base;
}

describe("economy module RPC authorization", () => {
  beforeEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("denies a member without Manage Server or the admin permit", async () => {
    const result = await callRoute(
      findRoute(economyRpcRoutes, AdjustPath, "POST"),
      services({ allow: false }),
      {
        body: {
          actorId: MemberId,
          targetId: MemberId,
          action: "add",
          amount: "10",
          reason: "Test",
        },
      },
    );

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "forbidden" });
  });

  it("denies an actor that does not belong to the guild", async () => {
    const result = await callRoute(
      findRoute(economyRpcRoutes, AdjustPath, "POST"),
      services(),
      {
        body: {
          actorId: "823456789012345678",
          targetId: MemberId,
          action: "add",
          amount: "10",
          reason: "Test",
        },
      },
    );

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "not_a_member" });
  });

  it("denies a cross-guild request for a guild the bot is not in", async () => {
    const result = await callRoute(
      findRoute(economyRpcRoutes, AdjustPath, "POST"),
      services(),
      {
        guildId: OtherGuildId,
        body: {
          actorId: AdminId,
          targetId: MemberId,
          action: "add",
          amount: "10",
          reason: "Test",
        },
      },
    );

    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: "guild_not_found" });
  });

  it("requires the actor id on reads", async () => {
    const result = await callRoute(
      findRoute(economyRpcRoutes, StatePath, "GET"),
      services(),
      { query: {} },
    );

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "invalid_actor" });
  });
});

describe("economy module RPC leaderboard", () => {
  beforeEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("clamps an oversized page to the last page", async () => {
    const delegate = services();
    const base = withEconomy(delegate, {
      count: vi.fn(async () => 45),
      leaderboard: vi.fn(async () => []),
    });

    const result = await callRoute(
      findRoute(economyRpcRoutes, LeaderboardPath, "GET"),
      base,
      { query: { actorId: AdminId, page: "9999" } },
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      page: 5,
      totalPages: 5,
      total: 45,
      perPage: 10,
      rows: [],
    });
  });

  it("falls back to the first page for an invalid page value", async () => {
    const base = withEconomy(services(), {
      count: vi.fn(async () => 0),
      leaderboard: vi.fn(async () => []),
    });

    const result = await callRoute(
      findRoute(economyRpcRoutes, LeaderboardPath, "GET"),
      base,
      { query: { actorId: AdminId, page: "-4" } },
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ page: 1, totalPages: 1, rows: [] });
  });
});

describe("economy module RPC adjust", () => {
  beforeEach(() => {
    delete process.env.OWNER_IDS;
  });

  function adjustable(overrides: Record<string, unknown> = {}) {
    return withEconomy(services(), {
      count: vi.fn(async () => 1),
      leaderboard: vi.fn(async () => []),
      getOrCreate: vi.fn(async () => ({
        guildId: GuildId,
        userId: MemberId,
        balance: 100n,
        bankBalance: 0n,
        totalEarned: 0n,
        totalSpent: 0n,
        lastDailyAt: null,
        lastWeeklyAt: null,
        lastWorkAt: null,
      })),
      credit: vi.fn(async () => undefined),
      debit: vi.fn(async () => true),
      ...overrides,
    });
  }

  it("applies an adjustment for an admin actor", async () => {
    const base = adjustable();

    const result = await callRoute(
      findRoute(economyRpcRoutes, AdjustPath, "POST"),
      base,
      {
        body: {
          actorId: AdminId,
          targetId: MemberId,
          action: "add",
          amount: "50",
          reason: "Event prize",
        },
      },
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      adjustment: {
        targetId: MemberId,
        action: "add",
        amount: "50",
        balanceBefore: "100",
        balanceAfter: "150",
        replayed: false,
      },
    });
  });

  it("rejects a bot target, an empty reason, and a bad amount", async () => {
    const route = findRoute(economyRpcRoutes, AdjustPath, "POST");
    const base = adjustable();

    const botTarget = await callRoute(route, base, {
      body: {
        actorId: AdminId,
        targetId: BotId,
        action: "add",
        amount: "5",
        reason: "Test",
      },
    });
    expect(botTarget.status).toBe(400);
    expect(botTarget.body).toEqual({ error: "bot_target" });

    const emptyReason = await callRoute(route, base, {
      body: {
        actorId: AdminId,
        targetId: MemberId,
        action: "add",
        amount: "5",
        reason: "  ",
      },
    });
    expect(emptyReason.status).toBe(400);
    expect(emptyReason.body).toEqual({ error: "invalid_reason" });

    const badAmount = await callRoute(route, base, {
      body: {
        actorId: AdminId,
        targetId: MemberId,
        action: "add",
        amount: "1.5",
        reason: "Test",
      },
    });
    expect(badAmount.status).toBe(400);
    expect(badAmount.body).toEqual({ error: "invalid_amount" });
  });

  it("reports insufficient funds without writing a balance", async () => {
    const credit = vi.fn(async () => undefined);
    const base = adjustable({
      debit: vi.fn(async () => false),
      credit,
    });

    const result = await callRoute(
      findRoute(economyRpcRoutes, AdjustPath, "POST"),
      base,
      {
        body: {
          actorId: AdminId,
          targetId: MemberId,
          action: "remove",
          amount: "500",
          reason: "Refund reversal",
        },
      },
    );

    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: "insufficient_funds" });
    expect(credit).not.toHaveBeenCalled();
  });
});
