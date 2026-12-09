import { logger } from "@lumi/observability";
import type { Redis } from "ioredis";

export interface ClusterStatus {
  clusterId: number;
  shardIds: number[];
  totalShards: number;
  guildCount: number;
  memberCount: number;
  ping: number;
  memoryBytes: number;
  uptimeSec: number;
  status: "ready" | "connecting" | "resuming" | "draining";
  updatedAt: number;
}

export interface AggregatedMetrics {
  totalClusters: number;
  totalShards: number;
  totalGuilds: number;
  totalMembers: number;
  averagePing: number;
  totalMemoryBytes: number;
  clusters: ClusterStatus[];
}

const StatusTtlSeconds = 30;

export class ClusterRegistry {
  private readonly redis: Redis;
  private readonly keyPrefix = "lumi:cluster:status:";
  private heartbeatInterval: NodeJS.Timeout | null = null;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  async publishStatus(status: ClusterStatus): Promise<void> {
    await this.redis.set(
      `${this.keyPrefix}${status.clusterId}`,
      JSON.stringify(status),
      "EX",
      StatusTtlSeconds,
    );
  }

  startHeartbeat(
    getStatus: () => Promise<ClusterStatus> | ClusterStatus,
    intervalMs = 15_000,
  ): void {
    this.stopHeartbeat();
    const run = async () => {
      try {
        const status = await getStatus();
        await this.publishStatus(status);
      } catch (error) {
        logger.error("Failed to publish cluster heartbeat", { error });
      }
    };

    void run();
    this.heartbeatInterval = setInterval(() => void run(), intervalMs);
    this.heartbeatInterval.unref();
  }

  stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  async getCluster(clusterId: number): Promise<ClusterStatus | null> {
    const data = await this.redis.get(`${this.keyPrefix}${clusterId}`);
    if (!data) return null;
    try {
      return JSON.parse(data) as ClusterStatus;
    } catch {
      return null;
    }
  }

  async getAllClusters(): Promise<ClusterStatus[]> {
    const keySet = new Set<string>();
    let cursor = "0";
    do {
      const [nextCursor, batch] = await this.redis.scan(
        cursor,
        "MATCH",
        `${this.keyPrefix}*`,
        "COUNT",
        100,
      );
      cursor = nextCursor;
      for (const key of batch) keySet.add(key);
    } while (cursor !== "0");

    const keys = Array.from(keySet);
    if (keys.length === 0) return [];

    const values = await this.redis.mget(...keys);
    const clusters: ClusterStatus[] = [];
    for (const raw of values) {
      if (!raw) continue;
      try {
        clusters.push(JSON.parse(raw) as ClusterStatus);
      } catch {
        logger.warn("Discarding unparsable cluster status entry");
      }
    }

    return clusters.sort((left, right) => left.clusterId - right.clusterId);
  }

  async getAggregatedMetrics(): Promise<AggregatedMetrics> {
    const clusters = await this.getAllClusters();

    let totalGuilds = 0;
    let totalMembers = 0;
    let totalMemoryBytes = 0;
    let totalPing = 0;
    let validPings = 0;
    const allShards = new Set<number>();

    for (const cluster of clusters) {
      totalGuilds += cluster.guildCount;
      totalMembers += cluster.memberCount;
      totalMemoryBytes += cluster.memoryBytes;
      if (cluster.ping >= 0) {
        totalPing += cluster.ping;
        validPings++;
      }
      for (const shardId of cluster.shardIds) {
        allShards.add(shardId);
      }
    }

    return {
      totalClusters: clusters.length,
      totalShards: allShards.size,
      totalGuilds,
      totalMembers,
      averagePing: validPings > 0 ? Math.round(totalPing / validPings) : 0,
      totalMemoryBytes,
      clusters,
    };
  }

  async unregister(clusterId: number): Promise<void> {
    this.stopHeartbeat();
    await this.redis.del(`${this.keyPrefix}${clusterId}`);
  }
}
