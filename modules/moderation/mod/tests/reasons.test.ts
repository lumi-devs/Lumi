import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { AutocompleteInteraction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  filterRecentReasons,
  mergeRecentReasons,
  readRecentReasons,
  reasonAutocomplete,
  rememberReason,
} from "../reasons.js";

describe("recent moderation reasons", () => {
  it("keeps the newest reason first and removes case-insensitive duplicates", () => {
    expect(mergeRecentReasons(["Spam", "Raid"], "spam")).toEqual([
      "spam",
      "Raid",
    ]);
  });

  it("ignores the default reason and empty input", () => {
    expect(mergeRecentReasons(["Spam"], "No reason provided")).toEqual([
      "Spam",
    ]);
    expect(mergeRecentReasons(["Spam"], "   ")).toEqual(["Spam"]);
  });

  it("bounds stored reasons to the newest 25", () => {
    const existing = Array.from({ length: 30 }, (_, index) => `reason-${index}`);
    const merged = mergeRecentReasons(existing, "newest");
    expect(merged).toHaveLength(25);
    expect(merged[0]).toBe("newest");
    expect(merged).not.toContain("reason-29");
  });

  it("filters autocomplete choices by the typed query", () => {
    expect(
      filterRecentReasons(["Spam posting", "Raid attempt", "spam links"], "SPAM"),
    ).toEqual(["Spam posting", "spam links"]);
  });

  it("stores and reads reasons per guild", async () => {
    const services = createMockModuleServices({ moduleName: "mod" });
    await rememberReason(services, "guild-1", "Spam");
    await rememberReason(services, "guild-1", "Raid");
    await rememberReason(services, "guild-2", "Advertising");

    await expect(readRecentReasons(services, "guild-1")).resolves.toEqual([
      "Raid",
      "Spam",
    ]);
    await expect(readRecentReasons(services, "guild-2")).resolves.toEqual([
      "Advertising",
    ]);
  });

  it("answers the reason option with recent choices", async () => {
    const services = createMockModuleServices({ moduleName: "mod" });
    await rememberReason(services, "guild-1", "Spam");
    await rememberReason(services, "guild-1", "Raid");
    const respond = vi.fn(async () => undefined);
    const interaction = {
      guildId: "guild-1",
      options: {
        getFocused: () => ({ name: "reason", value: "ra" }),
      },
      respond,
    } as unknown as AutocompleteInteraction;

    await reasonAutocomplete(interaction, services);

    expect(respond).toHaveBeenCalledWith([{ name: "Raid", value: "Raid" }]);
  });

  it("ignores autocomplete for other options", async () => {
    const services = createMockModuleServices({ moduleName: "mod" });
    const respond = vi.fn(async () => undefined);
    const interaction = {
      guildId: "guild-1",
      options: {
        getFocused: () => ({ name: "user", value: "ra" }),
      },
      respond,
    } as unknown as AutocompleteInteraction;

    await reasonAutocomplete(interaction, services);

    expect(respond).toHaveBeenCalledWith([]);
  });
});
