import type { LoadedModule } from "@lumi/module-runtime";
import { describe, expect, it, vi } from "vitest";
import { CommandRegistry, ModuleHost } from "../../src/core/modules.ts";
import { baseBotServices } from "./fixtures/botServices.js";

function definition(
  name: string,
  options: { commands?: string[]; listeners?: string[] } = {},
) {
  return {
    name,
    displayName: name,
    emoji: "x",
    description: "",
    version: "1.0.0",
    config: {},
    configFields: [],
    commands: (options.commands ?? []).map((command) => ({
      data: { name: command, toJSON: () => ({ name: command }) },
      execute: async () => {},
    })),
    listeners: (options.listeners ?? []).map((event) => ({
      event,
      handler: async () => {},
    })),
    tasks: [],
    onLoad: async () => [],
    onUnload: async () => {},
  } as any;
}

function loadedModule(
  name: string,
  options: { commands?: string[]; listeners?: string[] } = {},
): LoadedModule {
  return {
    manifest: {
      apiVersion: 3,
      name,
      displayName: name,
      emoji: "x",
      description: "",
      version: "1.0.0",
      entry: "index.ts",
      dependencies: {},
      requirements: [],
      conflicts: [],
      configFields: [],
    },
    definition: definition(name, options),
    path: `/tmp/${name}`,
    origin: "bundled",
  };
}

function fakeLoader(initial: LoadedModule[]) {
  const modules = new Map(
    initial.map((module) => [module.manifest.name, module]),
  );

  return {
    discover: vi.fn(async () => Array.from(modules.values())),
    loadAll: vi.fn(async (targets: LoadedModule[]) => ({
      loaded: targets,
      failed: [],
    })),
    loadOne: vi.fn(async (target: LoadedModule) => target),
    unload: vi.fn(async (name: string) => {
      const module = modules.get(name);
      if (!module) return [];
      modules.delete(name);
      return [module];
    }),
    reload: vi.fn(async (name: string) => {
      const current = modules.get(name);
      if (current) {
        modules.set(name, {
          ...current,
          definition: definition(name, { commands: ["reloaded"] }),
        });
      }
    }),
    getModule: vi.fn((name: string) => modules.get(name)),
    isEnabled: vi.fn((_guildId: string, name: string) => modules.has(name)),
    setAddonValidator: vi.fn(),
    setServicesResolver: vi.fn(),
    listAll: vi.fn(() => Array.from(modules.values())),
  };
}

function setup(initial: LoadedModule[]) {
  const registry = new CommandRegistry();
  const loader = fakeLoader(initial);
  const client = {
    on: vi.fn(),
    once: vi.fn(),
    off: vi.fn(),
    isReady: () => true,
  };
  const syncCommands = vi.fn(async () => {});
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const host = new ModuleHost({
    client: client as any,
    loader: loader as any,
    registry,
    services: baseBotServices(),
    logger,
    syncCommands,
  });

  return { host, registry, loader, client, syncCommands, logger };
}

describe("ModuleHost", () => {
  it("attaches commands and listeners when modules load", async () => {
    const demo = loadedModule("demo", {
      commands: ["ping"],
      listeners: ["messageCreate"],
    });
    const { host, registry, client, syncCommands } = setup([demo]);

    await host.load([demo]);

    expect(registry.get("ping")?.module).toBe("demo");
    expect(client.on).toHaveBeenCalledWith(
      "messageCreate",
      expect.any(Function),
    );
    expect(syncCommands).toHaveBeenCalledOnce();
  });

  it("shares one client listener across modules for the same event", async () => {
    const first = loadedModule("first", { listeners: ["messageCreate"] });
    const second = loadedModule("second", { listeners: ["messageCreate"] });
    const firstHandler = vi.fn(async () => {});
    const secondHandler = vi.fn(async () => {});
    first.definition.listeners[0].handler = firstHandler;
    second.definition.listeners[0].handler = secondHandler;
    const { host, client } = setup([first, second]);

    await host.load([first, second]);

    const listeners = client.on.mock.calls.filter(
      ([event]) => event === "messageCreate",
    );
    expect(listeners).toHaveLength(1);
    (listeners[0]![1] as (message: { guildId: string }) => void)({
      guildId: "guild",
    });
    expect(firstHandler).toHaveBeenCalledOnce();
    expect(secondHandler).toHaveBeenCalledOnce();
  });

  it("mounts a flat module by exact name", async () => {
    const addon = loadedModule("afk", { commands: ["afk"] });
    const { host, registry, loader } = setup([addon]);

    await host.mount("afk");

    expect(loader.loadOne).toHaveBeenCalledWith(addon);
    expect(registry.get("afk")?.module).toBe("afk");
  });

  it("detaches commands and listeners when a module unmounts", async () => {
    const demo = loadedModule("demo", {
      commands: ["ping"],
      listeners: ["messageCreate"],
    });
    const { host, registry, client } = setup([demo]);
    await host.load([demo]);

    await host.unmount("demo");

    expect(registry.get("ping")).toBeUndefined();
    expect(client.off).toHaveBeenCalledWith(
      "messageCreate",
      expect.any(Function),
    );
  });

  it("skips listeners for guilds where the module is disabled", async () => {
    const demo = loadedModule("demo", { listeners: ["messageCreate"] });
    const handler = vi.fn(async () => {});
    demo.definition.listeners[0].handler = handler;
    const { host, client, loader } = setup([demo]);
    loader.isEnabled.mockReturnValue(false);
    await host.load([demo]);

    const listener = client.on.mock.calls.find(
      ([event]) => event === "messageCreate",
    )?.[1] as (message: { guildId: string }) => void;
    listener({ guildId: "guild" });

    expect(loader.isEnabled).toHaveBeenCalledWith("guild", "demo");
    expect(handler).not.toHaveBeenCalled();
  });

  it("warns instead of failing when the interaction already expired", async () => {
    const demo = loadedModule("demo", { listeners: ["interactionCreate"] });
    demo.definition.listeners[0].handler = async () => {
      throw Object.assign(new Error("Unknown interaction"), { code: 10062 });
    };
    const { host, client, logger } = setup([demo]);
    await host.load([demo]);

    const listener = client.on.mock.calls.find(
      ([event]) => event === "interactionCreate",
    )?.[1] as (interaction: { guildId: string }) => void;
    listener({ guildId: "guild" });

    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledOnce());
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("re-registers commands after a reload", async () => {
    const demo = loadedModule("demo", { commands: ["ping"] });
    const { host, registry } = setup([demo]);
    await host.load([demo]);

    await host.reload("demo");

    expect(registry.get("ping")).toBeUndefined();
    expect(registry.get("reloaded")?.module).toBe("demo");
  });

  it("updates module state from modules invalidation bus and unsubscribes on unloadAll", async () => {
    const demo = loadedModule("demo");
    const registry = new CommandRegistry();
    const loader = {
      ...fakeLoader([demo]),
      setEnabled: vi.fn(async () => {}),
    };
    let handler: ((keys: string[]) => void) | undefined;
    const unsubscribe = vi.fn();
    const invalidation = {
      subscribe: vi.fn((cb: (keys: string[]) => void) => {
        handler = cb;
        return unsubscribe;
      }),
    };
    const host = new ModuleHost({
      client: { on: vi.fn(), once: vi.fn(), off: vi.fn() } as any,
      loader: loader as any,
      registry,
      services: baseBotServices(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      syncCommands: vi.fn(async () => {}),
      invalidation,
    });

    expect(invalidation.subscribe).toHaveBeenCalledWith(expect.any(Function));
    handler?.([
      "modules:guild-1:demo:0",
      "modules:guild-2:demo:1",
      "modules:guild-only",
      "other:guild-3:demo:1",
    ]);

    expect(loader.setEnabled).toHaveBeenCalledWith("demo", "guild-1", false);
    expect(loader.setEnabled).toHaveBeenCalledWith("demo", "guild-2", true);
    expect(loader.setEnabled).toHaveBeenCalledTimes(2);

    await host.unloadAll();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
