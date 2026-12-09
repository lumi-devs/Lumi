import type { ModuleServices } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSnipeConfigCache,
  readSnipeConfig,
  SnipeConfigSchema,
} from "../config.js";

function services(
  read: () => Promise<unknown>,
  warn = vi.fn(),
): ModuleServices {
  return createMockModuleServices({
    moduleName: "snipe",
    moduleConfig: {
      read: async () => read(),
      save: async () => undefined,
    },
    observability: { logger: { warn } },
  });
}

describe("snipe config", () => {
  beforeEach(() => {
    clearSnipeConfigCache();
  });

  it("parses the documented defaults when nothing is stored", async () => {
    const result = await readSnipeConfig(
      services(async () => undefined),
      "guild-1",
    );

    expect(result).toEqual({
      ok: true,
      config: {
        maxAgeMinutes: 15,
        maxPerChannel: 10,
        allowModeratorsOnly: true,
        logChannelId: null,
      },
    });
  });

  it("parses stored overrides", async () => {
    const result = await readSnipeConfig(
      services(async () => ({
        maxAgeMinutes: 5,
        maxPerChannel: 3,
        allowModeratorsOnly: false,
        logChannelId: "123456789012345678",
      })),
      "guild-1",
    );

    expect(result).toEqual({
      ok: true,
      config: {
        maxAgeMinutes: 5,
        maxPerChannel: 3,
        allowModeratorsOnly: false,
        logChannelId: "123456789012345678",
      },
    });
  });

  it("does not accept an enabled flag as configuration", () => {
    expect("enabled" in SnipeConfigSchema.shape).toBe(false);
  });

  it("disables the feature when the stored values are invalid", async () => {
    const warn = vi.fn();
    const result = await readSnipeConfig(
      services(async () => ({ maxAgeMinutes: 0 }), warn),
      "guild-1",
    );

    expect(result).toEqual({ ok: false, reason: "invalid" });
    expect(warn).toHaveBeenCalledWith(
      "[snipe] invalid configuration; feature disabled for this guild",
      expect.objectContaining({ guildId: "guild-1" }),
    );
  });

  it("disables the feature when the config read fails", async () => {
    const warn = vi.fn();
    const result = await readSnipeConfig(
      services(async () => {
        throw new Error("database unavailable");
      }, warn),
      "guild-1",
    );

    expect(result).toEqual({ ok: false, reason: "read-failed" });
    expect(warn).toHaveBeenCalledWith(
      "[snipe] configuration read failed; feature disabled",
      expect.objectContaining({ guildId: "guild-1" }),
    );
  });

  it("caches a successful read for the config ttl", async () => {
    const read = vi.fn(async () => ({ maxPerChannel: 4 }));
    const deps = services(read);

    await readSnipeConfig(deps, "guild-1");
    await readSnipeConfig(deps, "guild-1");

    expect(read).toHaveBeenCalledTimes(1);
  });

  it("re-reads after the cache is cleared", async () => {
    const read = vi.fn(async () => ({}));
    const deps = services(read);

    await readSnipeConfig(deps, "guild-1");
    clearSnipeConfigCache();
    await readSnipeConfig(deps, "guild-1");

    expect(read).toHaveBeenCalledTimes(2);
  });
});
