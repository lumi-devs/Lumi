import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import levelingModule from "../index.js";
import { stopXpSink } from "../level-up.js";

const messageListener = levelingModule.listeners.find(
  (listener) => listener.event === "messageCreate",
);

function services(options: {
  applyXpBatch: ReturnType<typeof vi.fn>;
  advanceLevel?: ReturnType<typeof vi.fn>;
  lastXpAtRows?: unknown;
}) {
  return createMockModuleServices({
    moduleName: "leveling",
    modules: { isEnabled: () => true },
    db: {
      leveling: {
        applyXpBatch: options.applyXpBatch,
        advanceLevel: options.advanceLevel ?? vi.fn(async () => true),
        ...(options.lastXpAtRows === undefined
          ? {}
          : { findUser: vi.fn(async () => options.lastXpAtRows) }),
      } as never,
    },
  });
}

function message(userId = "user-1") {
  return {
    inGuild: () => true,
    guildId: "guild-1",
    channelId: "channel-1",
    content: "hello there",
    author: { id: userId, bot: false },
    member: {
      id: userId,
      user: { bot: false },
      roles: { cache: { has: () => false, keys: () => new Map().keys() } },
      voice: { channelId: null },
    },
    guild: { id: "guild-1" },
  };
}

describe("leveling message xp", () => {
  it("buffers xp and never reads the user row per message", async () => {
    const applyXpBatch = vi.fn(async () => [
      { guildId: "guild-1", userId: "user-1", totalXp: 15n, level: 0 },
    ]);
    const servicesMock = services({ applyXpBatch });

    await messageListener?.handler(message() as never, servicesMock as never);
    expect(applyXpBatch).not.toHaveBeenCalled();

    await stopXpSink();

    expect(applyXpBatch).toHaveBeenCalledTimes(1);
    expect((applyXpBatch.mock.calls[0] as unknown[] | undefined)?.[0]).toEqual([
      {
        guildId: "guild-1",
        userId: "user-1",
        xp: 15,
        messageCount: 1,
        voiceMinutes: 0,
        lastXpAt: expect.any(Date),
      },
    ]);
  });

  it("claims the cooldown so concurrent messages grant xp once", async () => {
    const applyXpBatch = vi.fn(async () => []);
    const servicesMock = services({ applyXpBatch });

    await Promise.all([
      messageListener?.handler(message("user-2") as never, servicesMock as never),
      messageListener?.handler(message("user-2") as never, servicesMock as never),
      messageListener?.handler(message("user-2") as never, servicesMock as never),
    ]);
    await stopXpSink();

    expect(applyXpBatch).toHaveBeenCalledTimes(1);
    expect((applyXpBatch.mock.calls[0] as unknown[] | undefined)?.[0]).toEqual([
      expect.objectContaining({ userId: "user-2", xp: 15 }),
    ]);
  });

  it("advances the stored level when a flushed batch crosses a level", async () => {
    const applyXpBatch = vi.fn(async () => [
      { guildId: "guild-1", userId: "user-3", totalXp: 10_000n, level: 0 },
    ]);
    const advanceLevel = vi.fn(async () => true);
    const servicesMock = services({ applyXpBatch, advanceLevel });

    await messageListener?.handler(message("user-3") as never, servicesMock as never);
    await stopXpSink();

    expect(advanceLevel).toHaveBeenCalledWith(
      "guild-1",
      "user-3",
      expect.any(Number),
    );
  });
});
