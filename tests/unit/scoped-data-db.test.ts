import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabaseServices,
  disconnectDatabase,
  prisma,
} from "../../packages/db/src/index.js";
import { createScopedDataStore } from "../../packages/module-kit/src/data.js";
import { createMockModuleServices } from "../../packages/module-kit/src/testing.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("ScopedDataStore against PostgreSQL", () => {
  const guildA = `test-scope-a-${randomUUID()}`;
  const guildB = `test-scope-b-${randomUUID()}`;
  const moduleName = `test-scope-${randomUUID()}`;

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    await prisma.guild.createMany({ data: [{ id: guildA }, { id: guildB }] });
  });

  afterAll(async () => {
    await prisma.moduleData.deleteMany({ where: { moduleName } });
    await prisma.guild.deleteMany({ where: { id: { in: [guildA, guildB] } } });
    await disconnectDatabase();
  });

  function createStore(name = moduleName) {
    return createScopedDataStore(
      createDatabaseServices().moduleData,
      name,
      createMockModuleServices({ moduleName: name }),
    );
  }

  it("round-trips user() and global() writes and isolates guild() writes", async () => {
    const data = createStore();

    await data.user("u1").set("balance", 100);
    await data.global().set("maintenance", false);
    await data.guild(guildA).set("prefix", "!");
    await data.guild(guildB).set("prefix", "?");

    expect(await data.user("u1").get("balance")).toBe(100);
    expect(await data.user("u2").get("balance")).toBeNull();
    expect(await data.global().get("maintenance")).toBe(false);
    expect(await data.guild(guildA).get("prefix")).toBe("!");
    expect(await data.guild(guildB).get("prefix")).toBe("?");

    const rows = await prisma.moduleData.findMany({
      where: { moduleName },
      select: { scope: true, guildId: true, targetId: true },
      orderBy: { targetId: "asc" },
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        { scope: "global", guildId: null, targetId: "global" },
        { scope: "user", guildId: null, targetId: "user:u1" },
        { scope: "guild", guildId: guildA, targetId: "guild" },
        { scope: "guild", guildId: guildB, targetId: "guild" },
      ]),
    );
  });

  it("persists one audio session per guild through withLock", async () => {
    const audioModule = `${moduleName}-audio`;
    const audioStore = createStore(audioModule);

    await audioStore
      .guild(guildA)
      .withLock("activeSession", () =>
        audioStore
          .guild(guildA)
          .set("activeSession", { track: "song-a" }, { ttlMs: 60_000 }),
      );

    expect(await audioStore.guild(guildA).get("activeSession")).toEqual({
      track: "song-a",
    });
    expect(await audioStore.guild(guildB).get("activeSession")).toBeNull();

    const rows = await prisma.moduleData.findMany({
      where: { moduleName: audioModule, key: "activeSession" },
      select: { guildId: true, scope: true },
    });
    expect(rows).toEqual([{ guildId: guildA, scope: "guild" }]);
    await prisma.moduleData.deleteMany({ where: { moduleName: audioModule } });
  });
});
