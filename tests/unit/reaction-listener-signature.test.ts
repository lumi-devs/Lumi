import { EventEmitter } from "node:events";
import type { LoadedModule } from "@lumi/module-runtime";
import { describe, expect, it, vi } from "vitest";
import { reactionAddListener } from "../../modules/role-menus/menu/reaction-listener.js";
import { CommandRegistry, ModuleHost } from "../../src/core/modules.js";
import { baseBotServices } from "./fixtures/botServices.js";

function reactionModule(): LoadedModule {
  return {
    manifest: {
      apiVersion: 3,
      name: "role-menus",
      displayName: "Role Menus",
      emoji: "x",
      description: "",
      version: "1.0.0",
      entry: "index.ts",
      dependencies: {},
      requirements: [],
      conflicts: [],
      configFields: [],
    },
    path: "/tmp/role-menus",
    origin: "bundled",
    definition: {
      name: "role-menus",
      displayName: "Role Menus",
      emoji: "x",
      description: "",
      version: "1.0.0",
      config: {},
      configFields: [],
      commands: [],
      listeners: [reactionAddListener],
      tasks: [],
      onLoad: async () => [],
      onUnload: async () => {},
    } as never,
  };
}

describe("reaction listener signature", () => {
  it("receives services after the discord.js details argument", async () => {
    const module = reactionModule();
    const client = Object.assign(new EventEmitter(), { isReady: () => false });
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const loader = {
      discover: vi.fn(async () => [module]),
      loadAll: vi.fn(async (targets: LoadedModule[]) => ({
        loaded: targets,
        failed: [],
      })),
      loadOne: vi.fn(async (target: LoadedModule) => target),
      unload: vi.fn(async () => [module]),
      getModule: vi.fn(() => module),
      isEnabled: vi.fn(() => true),
      listAll: vi.fn(() => [module]),
      setAddonValidator: vi.fn(),
      setServicesResolver: vi.fn(),
    };

    const host = new ModuleHost({
      client: client as never,
      loader: loader as never,
      registry: new CommandRegistry(),
      services: baseBotServices(),
      logger,
      syncCommands: vi.fn(async () => {}),
    });

    await host.load([module]);
    client.emit(
      "messageReactionAdd",
      {
        message: { partial: false, id: "m", guild: { id: "g" } },
        emoji: { id: null, name: "x" },
      },
      { bot: false, id: "u" },
      {},
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(logger.error).not.toHaveBeenCalled();
  });
});
