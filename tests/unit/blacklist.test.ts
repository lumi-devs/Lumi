import { describe, expect, it } from "vitest";
import {
  clearGuildBlacklisted,
  clearUserBlacklisted,
  isBlocked,
  isGuildBlacklisted,
  setGuildBlacklisted,
  setUserBlacklisted,
} from "../../src/core/blacklist.ts";

function setup() {
  const guilds = new Map<string, { guildId: string; reason?: string | null }>();
  const users = new Map<string, { userId: string; reason?: string | null }>();
  const values = new Map<string, unknown>();
  const loaderCalls: string[] = [];
  const cache = {
    async getOrLoad<T>(
      key: string,
      ttlMs: number,
      loader: () => Promise<T | null | undefined>,
    ): Promise<T | null> {
      if (values.has(key)) return values.get(key) as T;
      loaderCalls.push(`${key}@${ttlMs}`);
      const loaded = await loader();
      if (loaded !== null && loaded !== undefined) values.set(key, loaded);
      return loaded ?? null;
    },
    async del(key: string) {
      values.delete(key);
    },
  };
  const prisma = {
    guildBlacklist: {
      findUnique: async ({ where }: { where: { guildId: string } }) =>
        guilds.get(where.guildId) ?? null,
      upsert: async ({
        where,
        create,
      }: {
        where: { guildId: string };
        create: { guildId: string; reason?: string | null };
      }) => {
        guilds.set(where.guildId, create);
        return create;
      },
      deleteMany: async ({ where }: { where: { guildId: string } }) => {
        guilds.delete(where.guildId);
        return { count: 1 };
      },
    },
    userBlacklist: {
      findUnique: async ({ where }: { where: { userId: string } }) =>
        users.get(where.userId) ?? null,
      upsert: async ({
        where,
        create,
      }: {
        where: { userId: string };
        create: { userId: string; reason?: string | null };
      }) => {
        users.set(where.userId, create);
        return create;
      },
      deleteMany: async ({ where }: { where: { userId: string } }) => {
        users.delete(where.userId);
        return { count: 1 };
      },
    },
  };
  return {
    prisma: prisma as never,
    cache: cache as never,
    values,
    loaderCalls,
  };
}

describe("blacklist cache", () => {
  it("looks up the user and guild block dimensions separately", async () => {
    const { prisma, cache, loaderCalls } = setup();
    await setUserBlacklisted(prisma, cache, "user", "abuse");

    await expect(isBlocked(prisma, cache, "guild", "user")).resolves.toBe(true);
    expect(loaderCalls).toEqual([
      "blocked:user:user@60000",
      "blocked:guild:guild@60000",
    ]);

    await isBlocked(prisma, cache, "guild", "user");
    expect(loaderCalls).toHaveLength(2);
  });

  it("skips the guild lookup when there is no guild", async () => {
    const { prisma, cache, loaderCalls } = setup();
    await setUserBlacklisted(prisma, cache, "user", "abuse");

    await expect(isBlocked(prisma, cache, null, "user")).resolves.toBe(true);
    expect(loaderCalls).toEqual(["blocked:user:user@60000"]);
  });

  it("shares nothing between guilds or users", async () => {
    const { prisma, cache } = setup();
    await setGuildBlacklisted(prisma, cache, "guild-a", "raid");

    await expect(isBlocked(prisma, cache, "guild-a", "user")).resolves.toBe(
      true,
    );
    await expect(isBlocked(prisma, cache, "guild-b", "user")).resolves.toBe(
      false,
    );
    await expect(isBlocked(prisma, cache, null, "user")).resolves.toBe(false);
  });

  it("drops the guild-level entry when the guild block changes", async () => {
    const { prisma, cache } = setup();

    await expect(isGuildBlacklisted(prisma, cache, "guild")).resolves.toBe(
      false,
    );
    await setGuildBlacklisted(prisma, cache, "guild", "rule breaker");
    await expect(isGuildBlacklisted(prisma, cache, "guild")).resolves.toBe(
      true,
    );

    await clearGuildBlacklisted(prisma, cache, "guild");
    await expect(isGuildBlacklisted(prisma, cache, "guild")).resolves.toBe(
      false,
    );
  });

  it("applies a user block change to cached presses immediately", async () => {
    const { prisma, cache } = setup();

    await expect(isBlocked(prisma, cache, "guild", "user")).resolves.toBe(
      false,
    );
    await setUserBlacklisted(prisma, cache, "user", "abuse");
    await expect(isBlocked(prisma, cache, "guild", "user")).resolves.toBe(true);

    await clearUserBlacklisted(prisma, cache, "user");
    await expect(isBlocked(prisma, cache, "guild", "user")).resolves.toBe(
      false,
    );
  });
});
