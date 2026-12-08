import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { renderStats, type StatsState } from "../render.js";

const guild = {
  id: "guild-1",
  name: "Guild",
  createdAt: new Date("2020-01-01T00:00:00.000Z"),
  memberCount: 3,
  iconURL: () => null,
  channels: { cache: new Map() },
  roles: { cache: new Map() },
  members: { cache: new Map() },
};

function state(sub: StatsState["sub"], overrides: Partial<StatsState> = {}): StatsState {
  return {
    sub,
    view: "overview",
    lookback: "7d",
    ownerId: "owner-1",
    target: "",
    page: 1,
    ...overrides,
  };
}

function services(stats: Record<string, unknown>) {
  return createMockModuleServices({
    moduleName: "stats",
    db: { stats: stats as never },
  });
}

const emptySnapshotHelpers = {
  findLatestSnapshot: vi.fn(async () => null),
  findSnapshotsSince: vi.fn(async () => []),
  snapshotAverages: vi.fn(async () => ({
    members: [0, 0, 0, 0],
    online: [0, 0, 0, 0],
    voice: [0, 0, 0, 0],
    channels: [0, 0, 0, 0],
    boosts: [0, 0, 0, 0],
  })),
};

describe("stats render load set", () => {
  it("loads snapshots only for the status view", async () => {
    const periodTotals = vi.fn();
    const messageSeries = vi.fn();
    const voiceSeries = vi.fn();
    const stats = {
      ...emptySnapshotHelpers,
      periodTotals,
      messageSeries,
      voiceSeries,
    };

    const rendered = await renderStats(
      services(stats),
      guild as never,
      state("status"),
    );

    expect(rendered.card.components).toHaveLength(1);
    expect(emptySnapshotHelpers.snapshotAverages).toHaveBeenCalledTimes(1);
    expect(periodTotals).not.toHaveBeenCalled();
    expect(messageSeries).not.toHaveBeenCalled();
    expect(voiceSeries).not.toHaveBeenCalled();
  });

  it("does not load voice data for the messages view", async () => {
    const periodTotals = vi.fn(async () => ({
      messages: [1, 1, 1, 1],
      voice: [0, 0, 0, 0],
      contributors: [1, 1, 1, 1],
      joins: [0, 0, 0, 0],
      leaves: [0, 0, 0, 0],
      boosts: [0, 0, 0, 0],
      unboosts: [0, 0, 0, 0],
    }));
    const messageSeries = vi.fn(async () => []);
    const voiceSeries = vi.fn(async () => []);
    const stats = {
      ...emptySnapshotHelpers,
      periodTotals,
      messageSeries,
      voiceSeries,
      sumMessages: vi.fn(async () => 4),
      messageTotalsByUser: vi.fn(async () => new Map([["user-1", 4]])),
      messageTotalsByChannel: vi.fn(async () => new Map([["channel-1", 4]])),
    };

    await renderStats(services(stats), guild as never, state("messages"));

    expect(periodTotals).toHaveBeenCalledTimes(1);
    expect(messageSeries).toHaveBeenCalledTimes(1);
    expect(voiceSeries).not.toHaveBeenCalled();
  });
});
