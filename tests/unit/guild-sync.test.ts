import { describe, expect, it, vi } from "vitest";
import { createGuildSync } from "../../src/core/guildSync.ts";

describe("createGuildSync", () => {
  it("seeds guild records and built-in permits", async () => {
    const upsert = vi.fn(async () => {});
    const seedBuiltinPermits = vi.fn(async () => {});
    const sync = createGuildSync({
      prisma: { guild: { upsert } } as never,
      permits: { seedBuiltinPermits } as never,
      moduleLoader: { listAll: () => [] } as never,
      logger: { warn: vi.fn() } as never,
    });

    await sync.syncRecord({
      id: "guild",
      name: "Guild",
      iconURL: () => "icon",
      ownerId: "owner",
    } as never);

    expect(upsert).toHaveBeenCalledWith({
      where: { id: "guild" },
      update: {
        name: "Guild",
        icon: "icon",
        ownerId: "owner",
        leftAt: null,
      },
      create: { id: "guild", name: "Guild", icon: "icon", ownerId: "owner" },
    });
    expect(seedBuiltinPermits).toHaveBeenCalledWith("guild");
  });

  it("inserts explicit enabled rows and applies stored disabled rows", async () => {
    const createMany = vi.fn(async () => ({ count: 2 }));
    const applyGuildEnablement = vi.fn();
    const sync = createGuildSync({
      prisma: {
        guildModule: {
          findMany: async () => [{ module: "disabled", enabled: false }],
          createMany,
        },
      } as never,
      permits: {} as never,
      moduleLoader: {
        listAll: () => [
          { manifest: { name: "disabled" } },
          { manifest: { name: "missing" } },
        ],
        applyGuildEnablement,
      } as never,
      logger: { warn: vi.fn() } as never,
    });

    await sync.syncModules("guild");

    expect(createMany).toHaveBeenCalledWith({
      data: [
        { guildId: "guild", module: "disabled", enabled: true },
        { guildId: "guild", module: "missing", enabled: true },
      ],
      skipDuplicates: true,
    });
    expect(applyGuildEnablement).toHaveBeenCalledWith("guild", ["disabled"]);
  });

  it("keeps an existing disabled row ahead of a new enabled row", async () => {
    const applyGuildEnablement = vi.fn();
    const sync = createGuildSync({
      prisma: {
        guildModule: {
          findMany: async () => [
            { module: "disabledFeature", enabled: false },
            { module: "enabledFeature", enabled: true },
          ],
          createMany: vi.fn(async () => ({ count: 0 })),
        },
      } as never,
      permits: {} as never,
      moduleLoader: {
        listAll: () => [
          { manifest: { name: "disabledFeature" } },
          { manifest: { name: "enabledFeature" } },
          { manifest: { name: "defaultFeature" } },
        ],
        applyGuildEnablement,
      } as never,
      logger: { warn: vi.fn() } as never,
    });

    await sync.syncModules("guild");

    expect(applyGuildEnablement).toHaveBeenCalledWith("guild", [
      "disabledFeature",
    ]);
  });

  it("marks guild as left by updating leftAt timestamp", async () => {
    const update = vi.fn(async () => {});
    const sync = createGuildSync({
      prisma: { guild: { update } } as never,
      permits: {} as never,
      moduleLoader: { listAll: () => [] } as never,
      logger: { warn: vi.fn(), info: vi.fn() } as never,
    });

    await sync.markLeft("guild-123");

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: "guild-123" },
      data: { leftAt: expect.any(Date) },
    });
  });
});
