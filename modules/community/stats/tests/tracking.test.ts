import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import statsModule from "../index.js";
import {
  flushStatsCounters,
  flushVoiceSessions,
  handleVoiceStateUpdate,
  shutdownStatsTracking,
} from "../tracking.js";

function bootServices(
  stats: Record<string, unknown>,
  enabled: () => boolean = () => true,
) {
  return createMockModuleServices({
    moduleName: "stats",
    modules: { isEnabled: enabled },
    db: { stats: stats as never },
  });
}

function message(overrides: Record<string, unknown> = {}) {
  const channelId = (overrides.channelId as string | undefined) ?? "channel-1";
  const author = {
    id: "user-1",
    bot: false,
    ...((overrides.author as Record<string, unknown> | undefined) ?? {}),
  };
  return {
    inGuild: () => true,
    guildId: "guild-1",
    channelId,
    author,
    member: overrides.member ?? null,
  };
}

function voiceState(channelId: string | null) {
  return {
    guild: { id: "guild-1" },
    member: {
      id: "user-1",
      user: { bot: false },
      roles: { cache: { keys: () => new Map<string, unknown>().keys() } },
    },
    channelId,
  };
}

function voiceRows(addVoiceSeconds: {
  mock: { calls: unknown[][] };
}): Array<{ bucketStart: Date; seconds: number }> {
  return addVoiceSeconds.mock.calls.flatMap(
    (call) => call[0] as Array<{ bucketStart: Date; seconds: number }>,
  );
}

const messageListener = statsModule.listeners.find(
  (listener) => listener.event === "messageCreate",
);

describe("stats message counters", () => {
  it("coalesces same-bucket messages into one batched write", async () => {
    const addMessageCounts = vi.fn(async () => undefined);
    const addVoiceSeconds = vi.fn(async () => undefined);
    const services = bootServices({ addMessageCounts, addVoiceSeconds });

    await messageListener?.handler(message() as never, services as never);
    await messageListener?.handler(message() as never, services as never);
    expect(addMessageCounts).not.toHaveBeenCalled();

    await flushStatsCounters();

    expect(addMessageCounts).toHaveBeenCalledTimes(1);
    const rows = (addMessageCounts.mock.calls[0] as unknown[] | undefined)?.[0] as Array<{
      guildId: string;
      channelId: string;
      userId: string;
      count: number;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      guildId: "guild-1",
      channelId: "channel-1",
      userId: "user-1",
      count: 2,
    });

    await shutdownStatsTracking(services as never);
  });

  it("ignores bot messages and ignored channels", async () => {
    const addMessageCounts = vi.fn(async () => undefined);
    const addVoiceSeconds = vi.fn(async () => undefined);
    const services = bootServices({ addMessageCounts, addVoiceSeconds });
    await services.moduleConfig.save("guild-1", "stats", "stats", {
      ignoredChannels: ["channel-ignored"],
    });

    await messageListener?.handler(
      message({ author: { bot: true } }) as never,
      services as never,
    );
    await messageListener?.handler(
      message({ channelId: "channel-ignored" }) as never,
      services as never,
    );
    await flushStatsCounters();

    expect(addMessageCounts).not.toHaveBeenCalled();
    await shutdownStatsTracking(services as never);
  });
});

describe("stats voice sessions", () => {
  it("writes the elapsed slice and resets the session on flush", async () => {
    const addVoiceSeconds = vi.fn(async () => undefined);
    const addMessageCounts = vi.fn(async () => undefined);
    const services = bootServices({ addMessageCounts, addVoiceSeconds });

    await handleVoiceStateUpdate(
      voiceState(null) as never,
      voiceState("channel-1") as never,
      services,
      1_000,
    );
    await flushVoiceSessions(services, 301_000);
    await flushVoiceSessions(services, 361_000);
    await flushStatsCounters();

    const rows = voiceRows(addVoiceSeconds);
    expect(rows.reduce((total, row) => total + row.seconds, 0)).toBe(360);
    expect(rows[0]?.bucketStart.getTime()).toBe(0);
    await shutdownStatsTracking(services, 361_000);
  });

  it("clamps disabled time to the last enabled check", async () => {
    let enabled = true;
    const addVoiceSeconds = vi.fn(async () => undefined);
    const addMessageCounts = vi.fn(async () => undefined);
    const services = bootServices(
      { addMessageCounts, addVoiceSeconds },
      () => enabled,
    );

    await handleVoiceStateUpdate(
      voiceState(null) as never,
      voiceState("channel-1") as never,
      services,
      0,
    );
    await handleVoiceStateUpdate(
      voiceState("channel-1") as never,
      voiceState("channel-1") as never,
      services,
      120_000,
    );
    enabled = false;
    await handleVoiceStateUpdate(
      voiceState("channel-1") as never,
      voiceState(null) as never,
      services,
      600_000,
    );
    await flushStatsCounters();

    const rows = voiceRows(addVoiceSeconds);
    expect(rows.reduce((total, row) => total + row.seconds, 0)).toBe(120);

    addVoiceSeconds.mockClear();
    await flushVoiceSessions(services, 900_000);
    await flushStatsCounters();
    expect(addVoiceSeconds).not.toHaveBeenCalled();
    await shutdownStatsTracking(services as never);
  });

  it("does not open a session while the module is disabled", async () => {
    const addVoiceSeconds = vi.fn(async () => undefined);
    const addMessageCounts = vi.fn(async () => undefined);
    const services = bootServices(
      { addMessageCounts, addVoiceSeconds },
      () => false,
    );

    await handleVoiceStateUpdate(
      voiceState(null) as never,
      voiceState("channel-1") as never,
      services,
      0,
    );
    await flushVoiceSessions(services, 300_000);
    await flushStatsCounters();

    expect(addVoiceSeconds).not.toHaveBeenCalled();
    await shutdownStatsTracking(services as never);
  });

  it("flushes active sessions on shutdown", async () => {
    const addVoiceSeconds = vi.fn(async () => undefined);
    const addMessageCounts = vi.fn(async () => undefined);
    const services = bootServices({ addMessageCounts, addVoiceSeconds });

    await handleVoiceStateUpdate(
      voiceState(null) as never,
      voiceState("channel-1") as never,
      services,
      0,
    );
    await shutdownStatsTracking(services, 90_000);

    const rows = voiceRows(addVoiceSeconds);
    expect(rows.reduce((total, row) => total + row.seconds, 0)).toBe(90);
  });
});
