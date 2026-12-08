import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CacheFacade } from "../src/cache.js";
import { createModuleDataHelpers } from "../src/community/moduleData.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

function createMemoryCache(): CacheFacade {
  const values = new Map<string, string>();
  const facade: CacheFacade = {
    distributed: false,
    async get<T>(key: string) {
      const raw = values.get(key);
      return raw === undefined ? null : (JSON.parse(raw) as T);
    },
    async getMany<T>(keys: readonly string[]) {
      const result = new Map<string, T | null>();
      for (const key of keys) {
        const raw = values.get(key);
        result.set(key, raw === undefined ? null : (JSON.parse(raw) as T));
      }
      return result;
    },
    async getString(key: string) {
      return values.get(key) ?? null;
    },
    async set(key: string, value: unknown) {
      values.set(key, JSON.stringify(value));
    },
    async setString(key: string, value: string) {
      values.set(key, value);
    },
    async del(key: string) {
      values.delete(key);
    },
    async getOrLoad<T>(
      key: string,
      _ttlMs: number,
      loader: () => Promise<T | null | undefined>,
    ) {
      const raw = values.get(key);
      if (raw !== undefined) return JSON.parse(raw) as T;
      return (await loader()) ?? null;
    },
    async setNx(key: string, value: string) {
      if (values.has(key)) return false;
      values.set(key, value);
      return true;
    },
    async incr(key: string) {
      return facade.incrBy(key, 1, 0);
    },
    async incrBy(key: string, amount: number) {
      const next = Number(values.get(key) ?? "0") + amount;
      values.set(key, String(next));
      return next;
    },
    async sAdd(): Promise<number> {
      return 0;
    },
    async sRem(): Promise<number> {
      return 0;
    },
    async sMembers(): Promise<string[]> {
      return [];
    },
    async sCard(): Promise<number> {
      return 0;
    },
    async takeLock(): Promise<(() => Promise<void>) | null> {
      return async () => {};
    },
  };
  return facade;
}

describe.skipIf(!databaseUrl)("moduleData scope, cursor, and retention", () => {
  let pool: Pool;
  let prisma: PrismaClient;
  const guildA = `test-guild-a-${randomUUID()}`;
  const guildB = `test-guild-b-${randomUUID()}`;
  const moduleName = `test-mod-${randomUUID()}`;
  const helper = () => createModuleDataHelpers({ prisma, cache: createMemoryCache() });

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.guild.createMany({
      data: [{ id: guildA }, { id: guildB }],
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.moduleData.deleteMany({ where: { moduleName } });
      await prisma.guild.deleteMany({ where: { id: { in: [guildA, guildB] } } });
      await prisma.$disconnect();
    }
    await pool?.end();
  });

  it("round-trips user, global, and guild scoped rows with the matching scope", async () => {
    const data = helper();

    await data.set(null, moduleName, "user:u1", "theme", "dark");
    await data.set(null, moduleName, "global", "maintenance", false);
    await data.set(guildA, moduleName, "guild", "prefix", "!");

    expect(await data.get(null, moduleName, "user:u1", "theme")).toBe("dark");
    expect(await data.get(null, moduleName, "global", "maintenance")).toBe(
      false,
    );
    expect(await data.get(guildA, moduleName, "guild", "prefix")).toBe("!");

    const rows = await prisma.moduleData.findMany({
      where: { moduleName },
      select: { scope: true, guildId: true, targetId: true, key: true },
      orderBy: { targetId: "asc" },
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        { scope: "global", guildId: null, targetId: "global", key: "maintenance" },
        { scope: "user", guildId: null, targetId: "user:u1", key: "theme" },
        { scope: "guild", guildId: guildA, targetId: "guild", key: "prefix" },
      ]),
    );
  });

  it("isolates guild scoped rows per guild", async () => {
    const data = helper();

    await data.set(guildA, moduleName, "guild", "prefix", "!");
    await data.set(guildB, moduleName, "guild", "prefix", "?");

    expect(await data.get(guildA, moduleName, "guild", "prefix")).toBe("!");
    expect(await data.get(guildB, moduleName, "guild", "prefix")).toBe("?");
    expect(
      await prisma.moduleData.count({ where: { moduleName, key: "prefix" } }),
    ).toBe(2);
  });

  it("surfaces write failures instead of swallowing them", async () => {
    const data = helper();

    await expect(
      data.set(`missing-guild-${randomUUID()}`, moduleName, "guild", "k", 1),
    ).rejects.toThrow();
  });

  it("paginates list results with a real cursor and hasMore", async () => {
    const pageModule = `${moduleName}-page`;
    const data = helper();
    for (let i = 0; i < 5; i++) {
      await data.set(guildA, pageModule, "guild", `k${i}`, i);
    }

    const first = await data.list<number>({
      scope: "guild",
      moduleName: pageModule,
      limit: 2,
    });
    expect(first.rows).toHaveLength(2);
    expect(first.hasMore).toBe(true);

    const seen: number[] = first.rows.map((row) => row.value);
    let cursor = first.rows.at(-1)!.id;
    let hasMore = first.hasMore;
    while (hasMore) {
      const page = await data.list<number>({
        scope: "guild",
        moduleName: pageModule,
        limit: 2,
        after: { id: cursor },
      });
      seen.push(...page.rows.map((row) => row.value));
      hasMore = page.hasMore;
      if (page.rows.length > 0) cursor = page.rows.at(-1)!.id;
    }

    expect(seen.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);

    const lastPage = await data.list<number>({
      scope: "guild",
      moduleName: pageModule,
      limit: 5,
    });
    expect(lastPage.rows).toHaveLength(5);
    expect(lastPage.hasMore).toBe(false);
    await prisma.moduleData.deleteMany({ where: { moduleName: pageModule } });
  });

  it("keeps atomic increments and claims working on every scope", async () => {
    const data = helper();

    expect(await data.incr(guildA, moduleName, "guild", "counter", 2)).toBe(2);
    expect(await data.incr(guildA, moduleName, "guild", "counter", 3)).toBe(5);
    expect(await data.incr(null, moduleName, "global", "counter", 1)).toBe(1);
    expect(await data.incr(null, moduleName, "user:u1", "counter", 4)).toBe(4);

    expect(
      await data.incrBounded(guildA, moduleName, "guild", "quota", 3, {
        min: 0,
        max: 5,
      }),
    ).toEqual({ ok: true, value: 3 });
    expect(
      await data.incrBounded(guildA, moduleName, "guild", "quota", 3, {
        min: 0,
        max: 5,
      }),
    ).toEqual({ ok: false, value: 3 });

    await data.set(guildA, moduleName, "guild", "once", { id: 1 });
    expect(await data.take(guildA, moduleName, "guild", "once")).toEqual({
      id: 1,
    });
    expect(await data.take(guildA, moduleName, "guild", "once")).toBeNull();

    await data.set(null, moduleName, "user:u1", "claim", { id: 2 });
    expect(
      await data.takeIf<{ id: number }>(
        null,
        moduleName,
        "user:u1",
        "claim",
        (value) => value.id === 2,
      ),
    ).toEqual({ id: 2 });
    expect(
      await data.takeIf<{ id: number }>(
        null,
        moduleName,
        "user:u1",
        "claim",
        () => true,
      ),
    ).toBeNull();
  });

  it("sweeps only rows expired beyond the retention window", async () => {
    const sweepModule = `${moduleName}-sweep`;
    const data = helper();

    await data.set(guildA, sweepModule, "guild", "expired", 1, { ttlMs: 1 });
    await data.set(guildB, sweepModule, "guild", "kept", 2);
    await new Promise((resolve) => setTimeout(resolve, 10));

    await data.sweepExpired({ retentionMs: 60_000 });
    expect(
      await prisma.moduleData.count({
        where: { moduleName: sweepModule, key: "expired" },
      }),
    ).toBe(1);

    const removed = await data.sweepExpired({ retentionMs: 0 });
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.moduleData.count({
        where: { moduleName: sweepModule, key: "expired" },
      }),
    ).toBe(0);
    expect(
      await prisma.moduleData.count({
        where: { moduleName: sweepModule, key: "kept" },
      }),
    ).toBe(1);
    await prisma.moduleData.deleteMany({ where: { moduleName: sweepModule } });
  });
});
