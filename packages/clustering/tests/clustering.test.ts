import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";
import {
  calculateConcurrencyBuckets,
  ClusterIpc,
  ClusterRegistry,
  getClusterForGuild,
  getClusterForShard,
  getProductionClientOptions,
  getShardForGuild,
  getShardListForCluster,
  parseShardList,
} from "../src/index.js";

describe("Shard and Cluster Math", () => {
  it("computes shard for guild snowflake accurately", () => {
    // Known snowflake test
    const guildId = "1000000000000000000";
    const totalShards = 1000;
    const expected = Number((BigInt(guildId) >> 22n) % BigInt(totalShards));

    expect(getShardForGuild(guildId, totalShards)).toBe(expected);
    expect(getShardForGuild(guildId, 1)).toBe(0);
    expect(getShardForGuild("0", 1000)).toBe(0);
  });

  it("computes cluster for shard correctly", () => {
    expect(getClusterForShard(0, 25)).toBe(0);
    expect(getClusterForShard(24, 25)).toBe(0);
    expect(getClusterForShard(25, 25)).toBe(1);
    expect(getClusterForShard(49, 25)).toBe(1);
    expect(getClusterForShard(50, 25)).toBe(2);
    expect(getClusterForShard(10, 0)).toBe(0);
  });

  it("computes cluster for guild snowflake directly", () => {
    const guildId = "987654321098765432";
    const totalShards = 1000;
    const shardsPerCluster = 25;
    const shard = getShardForGuild(guildId, totalShards);
    const expectedCluster = Math.floor(shard / shardsPerCluster);

    expect(getClusterForGuild(guildId, totalShards, shardsPerCluster)).toBe(
      expectedCluster,
    );
  });

  it("allocates shard lists to clusters with correct bounds", () => {
    // Cluster 0 with 25 shards
    expect(getShardListForCluster(0, 100, 25)).toEqual(
      Array.from({ length: 25 }, (_, i) => i),
    );

    // Cluster 3 (last cluster of 100 shards)
    expect(getShardListForCluster(3, 100, 25)).toEqual(
      Array.from({ length: 25 }, (_, i) => 75 + i),
    );

    // Out of range cluster
    expect(getShardListForCluster(4, 100, 25)).toEqual([]);

    // Clamped cluster at end of total shards
    expect(getShardListForCluster(0, 10, 25)).toEqual(
      Array.from({ length: 10 }, (_, i) => i),
    );
  });

  it("calculates identify concurrency buckets matching Discord LBS rules", () => {
    const shardIds = [0, 1, 2, 3, 16, 17, 32];
    const buckets = calculateConcurrencyBuckets(shardIds, 16);

    expect(buckets.size).toBe(16);
    expect(buckets.get(0)).toEqual([0, 16, 32]);
    expect(buckets.get(1)).toEqual([1, 17]);
    expect(buckets.get(2)).toEqual([2]);
    expect(buckets.get(3)).toEqual([3]);
    expect(buckets.get(4)).toEqual([]);
  });

  it("parses shard list strings and ranges correctly", () => {
    expect(parseShardList("0,1,2,3", 10)).toEqual([0, 1, 2, 3]);
    expect(parseShardList("0-4", 10)).toEqual([0, 1, 2, 3, 4]);
    expect(parseShardList("0-2,5-7", 10)).toEqual([0, 1, 2, 5, 6, 7]);
    expect(parseShardList(undefined, 4)).toEqual([0, 1, 2, 3]);
    expect(parseShardList([3, 1, 2], 10)).toEqual([1, 2, 3]);
    // Filters out-of-range shards
    expect(parseShardList("8-15", 10)).toEqual([8, 9]);
  });
});

describe("Production Cache Policy", () => {
  it("enforces lean memory limits and sweepers in large bot mode", () => {
    const options = getProductionClientOptions({
      shards: [0, 1, 2],
      shardCount: 100,
      leanMemory: true,
    });

    expect(options.shards).toEqual([0, 1, 2]);
    expect(options.shardCount).toBe(100);
    expect(options.makeCache).toBeDefined();
    expect(options.sweepers).toBeDefined();
    expect(options.sweepers?.messages).toBeDefined();
    expect(options.sweepers?.users).toBeDefined();

    // Verify GatewayIntentBits.GuildPresences (1 << 8 = 256) is NOT included in lean mode
    const intents = options.intents as number[];
    expect(intents.includes(256)).toBe(false);
  });

  it("allows non-lean memory mode when explicitly configured", () => {
    const options = getProductionClientOptions({
      leanMemory: false,
    });

    // In non-lean mode, GuildPresences (256) is preserved
    const intents = options.intents as number[];
    expect(intents.includes(256)).toBe(true);
    expect(options.makeCache).toBeUndefined();
  });
});

describe("Cluster Registry", () => {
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
      mget: vi.fn(async (...keys: string[]) =>
        keys.map((k) => storage.get(k) ?? null),
      ),
      del: vi.fn(async (key: string) => {
        storage.delete(key);
        return 1;
      }),
    } as unknown as Redis;

    const registry = new ClusterRegistry(mockRedis);

    // Publish Cluster 0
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

    // Publish Cluster 1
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

    const allClusters = await registry.getAllClusters();
    expect(allClusters.length).toBe(2);

    const aggregated = await registry.getAggregatedMetrics();
    expect(aggregated.totalClusters).toBe(2);
    expect(aggregated.totalShards).toBe(4);
    expect(aggregated.totalGuilds).toBe(4500);
    expect(aggregated.totalMembers).toBe(1100000);
    expect(aggregated.averagePing).toBe(30);

    await registry.unregister(0);
    const afterDel = await registry.getCluster(0);
    expect(afterDel).toBeNull();
  });
});
describe("Cluster IPC", () => {
  it("handles local requests directly without Redis dispatch", async () => {
    const mockRedis = {
      connect: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      publish: vi.fn().mockResolvedValue(1),
      duplicate: vi.fn().mockReturnThis(),
      on: vi.fn(),
      quit: vi.fn().mockResolvedValue("OK"),
    } as unknown as Redis;

    const ipc = new ClusterIpc(0, mockRedis);
    await ipc.start();

    ipc.registerHandler("PING", (data) => {
      const msg =
        typeof data === "object" && data !== null && "msg" in data
          ? (data as { msg: string }).msg
          : "";
      return `PONG: ${msg}`;
    });

    // Local request to Cluster 0
    const response = await ipc.request<string>(0, "PING", { msg: "hello" });
    expect(response).toBe("PONG: hello");

    await ipc.close();
  });
});
