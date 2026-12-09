import { EventEmitter } from "node:events";
import type { LoadedModule } from "@lumi/module-runtime";
import { describe, expect, it, vi } from "vitest";
import { CommandRegistry, ModuleHost } from "../../src/core/modules.js";
import { baseBotServices } from "./fixtures/botServices.js";

function moduleWithListener(
  received: Array<Record<string, unknown>>,
): LoadedModule {
  return {
    manifest: {
      apiVersion: 3,
      name: "probe",
      displayName: "Probe",
      emoji: "x",
      description: "",
      version: "1.0.0",
      entry: "index.ts",
      dependencies: {},
      requirements: [],
      conflicts: [],
      configFields: [],
    },
    path: "/tmp/probe",
    origin: "bundled",
    definition: {
      name: "probe",
      displayName: "Probe",
      emoji: "x",
      description: "",
      version: "1.0.0",
      config: {},
      configFields: [],
      commands: [],
      listeners: [
        {
          event: "messageReactionAdd",
          handler: async (...args: unknown[]) => {
            received.push(args.at(-1) as Record<string, unknown>);
          },
        },
      ],
      tasks: [],
      onLoad: async () => [],
      onUnload: async () => {},
    } as never,
  };
}

describe("module listener services", () => {
  it("passes module-scoped services with a registry accessor", async () => {
    const received: Array<Record<string, unknown>> = [];
    const module = moduleWithListener(received);
    const client = Object.assign(new EventEmitter(), { isReady: () => true });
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
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      syncCommands: vi.fn(async () => {}),
    });

    await host.load([module]);
    client.emit("messageReactionAdd", { guild: { id: "g" } }, { id: "u" });

    expect(received).toHaveLength(1);
    const services = received[0]!;
    expect(services.moduleName).toBe("probe");
    expect(
      (
        services.modules as {
          isEnabled: (guildId: string, name: string) => boolean;
        }
      ).isEnabled("g", "probe"),
    ).toBe(true);
  });
});
