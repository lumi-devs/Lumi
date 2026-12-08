import { describe, expect, it } from "vitest";
import {
  CommandRegistry,
  type RegisteredCommand,
} from "../../src/core/modules.ts";

function command(
  name: string,
  aliases: string[] = [],
  module: string | null = "demo",
): RegisteredCommand {
  return {
    data: { name, toJSON: () => ({ name }) },
    execute: async () => {},
    aliases,
    module,
  } as unknown as RegisteredCommand;
}

describe("CommandRegistry", () => {
  it("registers commands and their aliases", () => {
    const registry = new CommandRegistry();

    registry.add(command("ping", ["p"]));
    expect(registry.get("ping")?.data.name).toBe("ping");
    expect(registry.get("PING")?.data.name).toBe("ping");
    expect(registry.get("p")?.data.name).toBe("ping");
    expect(registry.size).toBe(1);
    expect(registry.aliasCount).toBe(1);
  });

  it("normalizes command names when registering", () => {
    const registry = new CommandRegistry();

    registry.add(command("Ping"));
    expect(registry.get("ping")?.data.name).toBe("Ping");
    expect(registry.get("PING")?.data.name).toBe("Ping");
    expect(registry.size).toBe(1);
  });

  it("throws when two modules claim the same top-level command name", () => {
    const registry = new CommandRegistry();
    registry.add(command("work", [], "economy"));

    expect(() => registry.add(command("work", [], "economy-games"))).toThrow(
      /\/work.*module "economy".*module "economy-games"/,
    );
    expect(registry.get("work")?.module).toBe("economy");
    expect(registry.size).toBe(1);
  });

  it("throws when a module command collides with a builtin command", () => {
    const registry = new CommandRegistry();
    registry.add(command("ping", [], null));

    expect(() => registry.add(command("ping", [], "utility"))).toThrow(
      /the bot core.*module "utility"/,
    );
  });

  it("skips aliases that collide with commands or other aliases", () => {
    const registry = new CommandRegistry();

    registry.add(command("ping", ["p"]));
    registry.add(command("pong", ["p", "ping"]));

    expect(registry.get("p")?.data.name).toBe("ping");
    expect(registry.get("ping")?.data.name).toBe("ping");
    expect(registry.aliasCount).toBe(1);
  });

  it("removes the commands and aliases of one module", () => {
    const registry = new CommandRegistry();

    registry.add(command("ping", ["p"], "demo"));
    registry.add(command("help", ["h"], "other"));

    registry.removeModule("demo");

    expect(registry.get("ping")).toBeUndefined();
    expect(registry.get("p")).toBeUndefined();
    expect(registry.get("help")?.data.name).toBe("help");
    expect(registry.size).toBe(1);
  });

  it("serialises registered commands as a slash payload", () => {
    const registry = new CommandRegistry();

    registry.add(command("ping"));
    registry.add(command("help"));

    expect(registry.payload()).toEqual([{ name: "ping" }, { name: "help" }]);
  });
});
