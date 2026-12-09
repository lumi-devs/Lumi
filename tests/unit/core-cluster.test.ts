import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";
import { getProductionClientOptions } from "../../src/core/cluster/clientOptions.ts";
import { ClusterIpc } from "../../src/core/cluster/ipc.ts";
import { ClusterRegistry } from "../../src/core/cluster/registry.ts";
import {
  getShardListForCluster,
  parseShardList,
} from "../../src/core/cluster/shards.ts";

describe("cluster shard assignment", () => {
  it("allocates shard lists to clusters with correct bounds", () => {
    expect(getShardListForCluster(0, 100, 25)).toEqual(
      Array.from({ length: 25 }, (_, i) => i),
    );
    expect(getShardListForCluster(3, 100, 25)).toEqual(
      Array.from({ length: 25 }, (_, i) => 75 + i),
    );
    expect(getShardListForCluster(4, 100, 25)).toEqual([]);
    expect(getShardListForCluster(0, 10, 25)).toEqual(
      Array.from({ length: 10 }, (_, i) => i),
    );
  });

  it("parses shard list strings and ranges", () => {
    expect(parseShardList("0,1,2,3", 10)).toEqual([0, 1, 2, 3]);
    expect(parseShardList("0-4", 10)).toEqual([0, 1, 2, 3, 4]);
    expect(parseShardList("0-2,5-7", 10)).toEqual([0, 1, 2, 5, 6, 7]);
    expect(parseShardList(undefined, 4)).toEqual([0, 1, 2, 3]);
    expect(parseShardList([3, 1, 2], 10)).toEqual([1, 2, 3]);
    expect(parseShardList("8-15", 10)).toEqual([8, 9]);
  });

  it("returns an empty slice instead of silently claiming shard 0", () => {
    expect(parseShardList("50-74", 50)).toEqual([]);
    expect(parseShardList("99", 10)).toEqual([]);
    expect(parseShardList("nope", 10)).toEqual([]);
  });
});

describe("production client options", () => {
  it("enforces lean memory limits and sweepers in large bot mode", () => {
    const options = getProductionClientOptions({
      shards: [0, 1, 2],
      shardCount: 100,
      leanMemory: true,
    });

    expect(options.shards).toEqual([0, 1, 2]);
    expect(options.shardCount).toBe(100);
    expect(options.makeCache).toBeDefined();
    expect(options.sweepers?.messages).toBeDefined();
    expect(options.sweepers?.users).toBeDefined();
    expect((options.intents as number[]).includes(256)).toBe(false);
  });

  it("keeps presences and the default cache when lean memory is off", () => {
    const options = getProductionClientOptions({ leanMemory: false });

    expect((options.intents as number[]).includes(256)).toBe(true);
    expect(options.makeCache).toBeUndefined();
  });
});

describe("ClusterRegistry", () => {
  it("publishes status, retrieves active clusters, and aggregates metrics", async () => {
    const storage = new Map<string, string>();

    const mockRedis = {
      set: vi.fn(async (key: string, value: string) => {
        storage.set(key, value);
        return "OK";
      }),
      get: vi.fn(async (key: string) => storage.get(key) ?? null),
      keys: vi.fn(async (pattern: string) => {
        const prefix = pattern.replace("*", "");
        return Array.from(storage.keys()).filter((k) => k.startsWith(prefix));
      }),
      scan: vi.fn(
        async (
          _cursor: string,
          _matchFlag: string,
          pattern: string,
          _countFlag: string,
          _count: number,
        ) => {
          const prefix = pattern.replace("*", "");
          return [
            "0",
            Array.from(storage.keys()).filter((k) => k.startsWith(prefix)),
          ] as [string, string[]];
        },
      ),
      mget: vi.fn(async (...keys: string[]) =>
        keys.map((k) => storage.get(k) ?? null),
      ),
      del: vi.fn(async (key: string) => {
        storage.delete(key);
        return 1;
      }),
    } as unknown as Redis;

    const registry = new ClusterRegistry(mockRedis);

    await registry.publishStatus({
      clusterId: 0,
      shardIds: [0, 1],
      totalShards: 4,
      guildCount: 2000,
      memberCount: 500000,
      ping: 25,
      memoryBytes: 100000000,
      uptimeSec: 100,
      status: "ready",
      updatedAt: Date.now(),
    });
    await registry.publishStatus({
      clusterId: 1,
      shardIds: [2, 3],
      totalShards: 4,
      guildCount: 2500,
      memberCount: 600000,
      ping: 35,
      memoryBytes: 120000000,
      uptimeSec: 120,
      status: "ready",
      updatedAt: Date.now(),
    });

    const cluster0 = await registry.getCluster(0);
    expect(cluster0?.guildCount).toBe(2000);
    expect(cluster0?.memberCount).toBe(500000);

    const aggregated = await registry.getAggregatedMetrics();
    expect(aggregated.totalClusters).toBe(2);
    expect(aggregated.totalShards).toBe(4);
    expect(aggregated.totalGuilds).toBe(4500);
    expect(aggregated.totalMembers).toBe(1100000);
    expect(aggregated.averagePing).toBe(30);

    await registry.unregister(0);
    expect(await registry.getCluster(0)).toBeNull();
  });
});

describe("ClusterIpc", () => {
  const mockRedis = () =>
    ({
      connect: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      publish: vi.fn().mockResolvedValue(1),
      duplicate: vi.fn().mockReturnThis(),
      on: vi.fn(),
      quit: vi.fn().mockResolvedValue("OK"),
    }) as unknown as Redis;

  it("resolves the first non-null local answer for a guild lookup", async () => {
    const ipc = new ClusterIpc(2, mockRedis());
    await ipc.start();

    ipc.registerHandler("GET_GUILD_INFO", (data) => {
      const guildId =
        typeof data === "object" && data !== null && "guildId" in data
          ? (data as { guildId: string }).guildId
          : "";
      return guildId === "known" ? { id: "known" } : null;
    });

    expect(
      await ipc.firstReply("GET_GUILD_INFO", { guildId: "known" }),
    ).toEqual({ id: "known" });

    await ipc.close();
  });

  it("returns null when no replica answers in time", async () => {
    const ipc = new ClusterIpc(0, mockRedis());
    await ipc.start();

    expect(await ipc.firstReply("MISSING", {}, 10)).toBeNull();

    await ipc.close();
  });
});
