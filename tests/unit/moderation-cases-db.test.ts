import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CacheFacade } from "../../packages/db/src/cache.js";
import {
  disconnectDatabase,
  getPrismaClient,
} from "../../packages/db/src/index.js";
import { createModerationHelpers } from "../../packages/db/src/moderation/moderation.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

const NoopCache = {} as CacheFacade;

describe.skipIf(!databaseUrl)("moderation guild case queries", () => {
  let prisma: PrismaClient;
  let moderation: ReturnType<typeof createModerationHelpers>;
  const guildA = `test-guild-a-${randomUUID()}`;
  const guildB = `test-guild-b-${randomUUID()}`;
  const targetOne = "223456789012345678";
  const targetTwo = "323456789012345678";
  const moderatorOne = "423456789012345678";
  const moderatorTwo = "523456789012345678";

  beforeAll(async () => {
    if (databaseUrl) process.env.DATABASE_URL = databaseUrl;
    prisma = getPrismaClient();
    moderation = createModerationHelpers({ prisma, cache: NoopCache });

    const now = Date.now();
    const day = 86_400_000;
    const rows = [
      {
        guildId: guildA,
        caseNumber: 1,
        type: "BAN",
        targetId: targetOne,
        moderatorId: moderatorOne,
        reason: "raid",
        active: true,
        metadata: { archived: false },
        createdAt: new Date(now - 4 * day),
      },
      {
        guildId: guildA,
        caseNumber: 2,
        type: "WARN",
        targetId: targetTwo,
        moderatorId: moderatorOne,
        reason: "spam",
        active: true,
        metadata: { archived: true },
        createdAt: new Date(now - 3 * day),
      },
      {
        guildId: guildA,
        caseNumber: 3,
        type: "TIMEOUT",
        targetId: targetOne,
        moderatorId: moderatorTwo,
        reason: "cooldown",
        active: false,
        metadata: {},
        createdAt: new Date(now - 2 * day),
      },
      {
        guildId: guildA,
        caseNumber: 4,
        type: "BAN",
        targetId: targetTwo,
        moderatorId: moderatorTwo,
        reason: "repeat",
        active: true,
        metadata: {},
        createdAt: new Date(now - day),
      },
      {
        guildId: guildB,
        caseNumber: 1,
        type: "BAN",
        targetId: targetOne,
        moderatorId: moderatorOne,
        reason: "other guild",
        active: true,
        metadata: {},
        createdAt: new Date(now),
      },
    ];
    await prisma.moderationCase.createMany({ data: rows });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.moderationCase.deleteMany({
        where: { guildId: { in: [guildA, guildB] } },
      });
      await disconnectDatabase();
    }
  });

  it("orders by case number and pages with a keyset cursor", async () => {
    const first = await moderation.listForGuild(guildA, {}, { limit: 2 });
    expect(first.rows.map((row) => row.caseNumber)).toEqual([4, 3]);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBe(3);

    const second = await moderation.listForGuild(
      guildA,
      {},
      { limit: 2, cursor: 3 },
    );
    expect(second.rows.map((row) => row.caseNumber)).toEqual([2, 1]);
    expect(second.hasMore).toBe(false);
  });

  it("reads newer rows for reverse paging", async () => {
    const page = await moderation.listForGuild(
      guildA,
      {},
      { limit: 2, cursor: 2, direction: "newer" },
    );
    expect(page.rows.map((row) => row.caseNumber)).toEqual([4, 3]);
    expect(page.hasMore).toBe(false);
  });

  it("filters by target, moderator, type, and active state", async () => {
    const target = await moderation.listForGuild(
      guildA,
      { targetId: targetOne },
      {},
    );
    expect(target.rows.map((row) => row.caseNumber)).toEqual([3, 1]);

    const moderator = await moderation.listForGuild(
      guildA,
      { moderatorId: moderatorTwo },
      {},
    );
    expect(moderator.rows.map((row) => row.caseNumber)).toEqual([4, 3]);

    const bans = await moderation.listForGuild(guildA, { type: "ban" }, {});
    expect(bans.rows.map((row) => row.caseNumber)).toEqual([4, 1]);

    const active = await moderation.listForGuild(guildA, { active: true }, {});
    expect(active.rows.map((row) => row.caseNumber)).toEqual([4, 2, 1]);
  });

  it("filters archived cases from metadata", async () => {
    const excluded = await moderation.listForGuild(
      guildA,
      { archived: "exclude" },
      {},
    );
    expect(excluded.rows.map((row) => row.caseNumber)).toEqual([4, 3, 1]);

    const only = await moderation.listForGuild(
      guildA,
      { archived: "only" },
      {},
    );
    expect(only.rows.map((row) => row.caseNumber)).toEqual([2]);

    const included = await moderation.listForGuild(
      guildA,
      { archived: "include" },
      {},
    );
    expect(included.rows.map((row) => row.caseNumber)).toEqual([4, 3, 2, 1]);
  });

  it("bounds the page size and counts matching rows", async () => {
    const page = await moderation.listForGuild(guildA, {}, { limit: 10_000 });
    expect(page.rows).toHaveLength(4);

    const count = await moderation.countForGuild(guildA, {
      archived: "exclude",
      targetId: targetOne,
    });
    expect(count).toBe(2);

    expect(await moderation.countForGuild(guildB, {})).toBe(1);
    expect(
      await moderation.listForGuild(guildB, { targetId: targetTwo }, {}),
    ).toMatchObject({ rows: [], hasMore: false, nextCursor: null });
  });
});
