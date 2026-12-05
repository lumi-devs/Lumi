import { describe, expect, it, vi } from "vitest";
import { MessageFlags } from "discord.js";
import type { Player } from "shoukaku";
import { getSuggestedBitrate, parseBitrateBoostCustomId } from "../bitrate.js";
import { AudioCustomIds } from "../constants.js";
import { applyPlayerFilter } from "../lavalink.js";
import { createBitratePromptCard } from "../ui.js";

describe("applyPlayerFilter", () => {
  it("clears all DSP filters with explicit reset values", async () => {
    const setFilters = vi.fn(async () => undefined);
    const clearFilters = vi.fn(async () => undefined);
    const player = {
      setFilters,
      clearFilters,
    } as unknown as Player;

    await applyPlayerFilter(player, "clear");

    expect(clearFilters).not.toHaveBeenCalled();
    expect(setFilters).toHaveBeenCalledTimes(1);
    expect(setFilters).toHaveBeenCalledWith(
      expect.objectContaining({
        timescale: { speed: 1.0, pitch: 1.0, rate: 1.0 },
        rotation: { rotationHz: 0 },
        tremolo: { frequency: 0, depth: 0 },
        vibrato: { frequency: 0, depth: 0 },
        karaoke: { level: 0, monoLevel: 0, filterBand: 220, filterWidth: 100 },
      }),
    );
  });

  it("resets previous filter fields when switching to another preset", async () => {
    const setFilters = vi.fn(async () => undefined);
    const player = {
      setFilters,
    } as unknown as Player;

    await applyPlayerFilter(player, "bassboostMedium");

    expect(setFilters).toHaveBeenCalledWith(
      expect.objectContaining({
        timescale: { speed: 1.0, pitch: 1.0, rate: 1.0 },
        rotation: { rotationHz: 0 },
        equalizer: expect.any(Array),
      }),
    );
  });
});

describe("voice channel bitrate prompt helpers", () => {
  it("suggests 96 kbps on unboosted guilds and 128 kbps on boosted guilds", () => {
    expect(getSuggestedBitrate(64_000, 96_000)).toEqual({
      currentKbps: 64,
      targetBitrate: 96_000,
      targetKbps: 96,
    });
    expect(getSuggestedBitrate(64_000, 384_000)).toEqual({
      currentKbps: 64,
      targetBitrate: 128_000,
      targetKbps: 128,
    });
  });

  it("returns null when channel bitrate already meets or exceeds the target", () => {
    expect(getSuggestedBitrate(96_000, 96_000)).toBeNull();
    expect(getSuggestedBitrate(128_000, 384_000)).toBeNull();
    expect(getSuggestedBitrate(384_000, 384_000)).toBeNull();
  });

  it("parses valid bitrate boost customIds and rejects malformed ones", () => {
    expect(
      parseBitrateBoostCustomId(
        `${AudioCustomIds.BitrateBoostPrefix}123456:96000`,
      ),
    ).toEqual({ channelId: "123456", targetBitrate: 96_000 });
    expect(parseBitrateBoostCustomId("audio:other:123:96000")).toBeNull();
    expect(
      parseBitrateBoostCustomId(
        `${AudioCustomIds.BitrateBoostPrefix}abc:96000`,
      ),
    ).toBeNull();
    expect(
      parseBitrateBoostCustomId(`${AudioCustomIds.BitrateBoostPrefix}123:100`),
    ).toBeNull();
  });

  it("builds a Components V2 bitrate prompt card", () => {
    const card = createBitratePromptCard("999", 64, 128_000, 128);
    expect(card.flags).toBe(MessageFlags.IsComponentsV2);
    expect(card.components).toHaveLength(1);
  });
});
