import { describe, expect, it, vi } from "vitest";
import { createCommandSync } from "../../src/core/commandSync.ts";
import { CommandRegistry } from "../../src/core/modules.ts";

describe("CommandSync", () => {
  it("clears global application commands on syncAll to prevent duplicates in slash list", async () => {
    const mockGlobalSet = vi.fn().mockResolvedValue([]);
    const mockGlobalFetch = vi
      .fn()
      .mockResolvedValue(new Map([["1", { name: "play" }]]));

    const mockClient = {
      guilds: {
        cache: new Map(),
      },
      application: {
        commands: {
          fetch: mockGlobalFetch,
          set: mockGlobalSet,
        },
      },
    } as any;

    const registry = new CommandRegistry();
    const loader = { isEnabled: () => true };
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    } as any;

    const commandSync = createCommandSync({
      client: mockClient,
      registry,
      moduleLoader: loader,
      logger,
    });

    await commandSync.syncAll();

    expect(mockGlobalFetch).toHaveBeenCalled();
    expect(mockGlobalSet).toHaveBeenCalledWith([]);
    expect(logger.info).toHaveBeenCalledWith(
      "Cleared duplicate global application commands",
      expect.objectContaining({ clearedCount: 1 }),
    );
  });
});
