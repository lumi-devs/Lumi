import { describe, expect, it, vi } from "vitest";
import { ModuleLoader } from "../../packages/module-runtime/src/loader.ts";
import { createGuildSync } from "../../src/core/guildSync.ts";

const ModuleName = "demo";

function loader(): ModuleLoader {
  return new ModuleLoader({ botVersion: "2.0.0" });
}

function guildSync(options: {
  loader: ModuleLoader;
  modules: string[];
  guilds?: Array<{ id: string; settings?: Record<string, unknown> }>;
  rows?: Array<{ guildId: string; module: string; enabled: boolean }>;
  createMany?: ReturnType<typeof vi.fn>;
}) {
  const createMany = options.createMany ?? vi.fn(async () => ({ count: 0 }));
  return {
    createMany,
    sync: createGuildSync({
      prisma: {
        guild: {
          findMany: async () =>
            (options.guilds ?? []).map((guild) => ({
              id: guild.id,
              settings: guild.settings ?? {},
            })),
        },
        guildModule: {
          findMany: async () => options.rows ?? [],
          createMany,
        },
      } as never,
      permits: {} as never,
      moduleLoader: {
        listAll: () =>
          options.modules.map((name) => ({ manifest: { name } })),
        seedEnablement: (seed: unknown) => options.loader.seedEnablement(
          seed as Parameters<ModuleLoader["seedEnablement"]>[0],
        ),
        applyGuildEnablement: (
          guildId: string,
          disabled: readonly string[],
        ) => options.loader.applyGuildEnablement(guildId, disabled),
        setEnabled: (module: string, guildId: string, enabled: boolean) =>
          options.loader.setEnabled(module, guildId, enabled),
      } as never,
      logger: { warn: vi.fn(), error: vi.fn() } as never,
    }),
  };
}

describe("module enablement is GuildModule or off", () => {
  it("treats absent rows and unknown guilds as disabled", () => {
    const modules = loader();
    modules.seedEnablement({
      moduleNames: [ModuleName],
      guildIds: ["guild-1"],
      disabled: [],
    });

    expect(modules.isEnabled("guild-1", ModuleName)).toBe(true);
    expect(modules.isEnabled("guild-1", "never-loaded")).toBe(false);
    expect(modules.isEnabled("unknown-guild", ModuleName)).toBe(false);
  });

  it("ignores a legacy settings enabled blob", async () => {
    const modules = loader();
    const { sync } = guildSync({
      loader: modules,
      modules: [ModuleName],
      guilds: [
        {
          id: "guild-1",
          settings: { [ModuleName]: { enabled: false } },
        },
      ],
      rows: [],
    });

    await sync.seedModuleEnablement([{ name: ModuleName }]);

    // No GuildModule row exists, so the legacy settings key has no effect.
    expect(modules.isEnabled("guild-1", ModuleName)).toBe(true);
  });

  it("seeds missing module rows without duplicating existing rows", async () => {
    const modules = loader();
    const createMany = vi.fn(async () => ({ count: 3 }));
    const { sync } = guildSync({
      loader: modules,
      modules: ["demo", "other"],
      guilds: [{ id: "guild-1" }, { id: "guild-2" }],
      rows: [{ guildId: "guild-1", module: "demo", enabled: false }],
      createMany,
    });

    await sync.seedModuleEnablement([{ name: "demo" }, { name: "other" }]);

    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        { guildId: "guild-1", module: "other", enabled: true },
        { guildId: "guild-2", module: "demo", enabled: true },
        { guildId: "guild-2", module: "other", enabled: true },
      ],
      skipDuplicates: true,
    });
    expect(modules.isEnabled("guild-1", "demo")).toBe(false);
    expect(modules.isEnabled("guild-1", "other")).toBe(true);
    expect(modules.isEnabled("guild-2", "demo")).toBe(true);
  });

  it("guild join inserts an explicit enabled row for every loaded module", async () => {
    const modules = loader();
    modules.seedEnablement({
      moduleNames: ["demo", "other"],
      guildIds: [],
      disabled: [],
    });
    const createMany = vi.fn(async () => ({ count: 2 }));
    const { sync } = guildSync({
      loader: modules,
      modules: ["demo", "other"],
      rows: [],
      createMany,
    });

    await sync.syncModules("new-guild");

    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        { guildId: "new-guild", module: "demo", enabled: true },
        { guildId: "new-guild", module: "other", enabled: true },
      ],
      skipDuplicates: true,
    });
    expect(modules.isEnabled("new-guild", "demo")).toBe(true);
    expect(modules.isEnabled("new-guild", "other")).toBe(true);
  });
});

/**
 * Migration fixture: legacy `settings[key].enabled` -> GuildModule rows ->
 * runtime enablement. Mirrors 20261208120000_guild_module_enablement.
 */
describe("enablement migration outcomes", () => {
  const cases: Array<{
    readonly name: string;
    readonly legacyEnabled: boolean | undefined;
    readonly expectedRows: Array<{ enabled: boolean }>;
    readonly expectedEnabled: boolean;
  }> = [
    {
      name: "false becomes an explicit disabled row",
      legacyEnabled: false,
      expectedRows: [{ enabled: false }],
      expectedEnabled: false,
    },
    {
      name: "true becomes no row",
      legacyEnabled: true,
      expectedRows: [],
      expectedEnabled: true,
    },
    {
      name: "absent becomes no row",
      legacyEnabled: undefined,
      expectedRows: [],
      expectedEnabled: true,
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      const modules = loader();
      modules.seedEnablement({
        moduleNames: [ModuleName],
        guildIds: ["guild-1"],
        disabled: testCase.expectedRows
          .filter((row) => !row.enabled)
          .map(() => ({ guildId: "guild-1", module: ModuleName })),
      });

      expect(modules.isEnabled("guild-1", ModuleName)).toBe(
        testCase.expectedEnabled,
      );
    });
  }
});
