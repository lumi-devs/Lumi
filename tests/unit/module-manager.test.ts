import { describe, expect, it, vi } from "vitest";
import { ModuleManager } from "../../src/core/ModuleManager.ts";

function setup(invalidation?: { invalidate: ReturnType<typeof vi.fn> }) {
  const moduleLoader = { setEnabled: vi.fn(async () => {}) };
  const prisma = {
    guild: { upsert: vi.fn(async () => ({})) },
    guildModule: { upsert: vi.fn(async () => ({})) },
  };
  const syncCommands = vi.fn(async () => {});
  const manager = new ModuleManager(
    moduleLoader as any,
    prisma as any,
    syncCommands,
    invalidation as any,
  );
  return { manager, moduleLoader, prisma, syncCommands };
}

describe("ModuleManager", () => {
  it("persists the disabled state, updates the loader, and resyncs that guild", async () => {
    const { manager, moduleLoader, prisma, syncCommands } = setup();

    await manager.disable("guild", "afk");

    expect(prisma.guildModule.upsert).toHaveBeenCalledWith({
      where: { guildId_module: { guildId: "guild", module: "afk" } },
      update: { enabled: false },
      create: { guildId: "guild", module: "afk", enabled: false },
    });
    expect(moduleLoader.setEnabled).toHaveBeenCalledWith("afk", "guild", false);
    expect(syncCommands).toHaveBeenCalledWith("guild");
  });

  it("resyncs the guild after enabling a module", async () => {
    const { manager, moduleLoader, syncCommands } = setup();

    await manager.enable("guild", "afk");

    expect(moduleLoader.setEnabled).toHaveBeenCalledWith("afk", "guild", true);
    expect(syncCommands).toHaveBeenCalledWith("guild");
  });

  it("publishes module state changes to InvalidationBus when provided", async () => {
    const invalidation = { invalidate: vi.fn(async () => {}) };
    const { manager } = setup(invalidation);

    await manager.disable("guild-1", "afk");
    await manager.enable("guild-1", "afk");

    expect(invalidation.invalidate).toHaveBeenNthCalledWith(1, "modules", [
      "guild-1:afk:0",
    ]);
    expect(invalidation.invalidate).toHaveBeenNthCalledWith(2, "modules", [
      "guild-1:afk:1",
    ]);
  });
});
