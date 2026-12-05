import { logger } from "@lumi/foundation";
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

export class ClusterRegistry {
  private readonly redis: Redis;
  private readonly keyPrefix = "lumi:cluster:status:";
  private readonly statusTtlSeconds = 30;
  private heartbeatInterval: NodeJS.Timeout | null = null;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  /**
   * Publishes cluster status to Redis with a TTL.
   */
  async publishStatus(status: ClusterStatus): Promise<void> {
    const key = `${this.keyPrefix}${status.clusterId}`;
    await this.redis.set(
      key,
      JSON.stringify(status),
      "EX",
      this.statusTtlSeconds,
    );
  }

  /**
   * Starts a background timer that repeatedly publishes cluster status.
   */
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

  /**
   * Stops the background heartbeat timer.
   */
  stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  /**
   * Retrieves status for a specific cluster.
   */
  async getCluster(clusterId: number): Promise<ClusterStatus | null> {
    const data = await this.redis.get(`${this.keyPrefix}${clusterId}`);
    if (!data) return null;
    try {
      return JSON.parse(data) as ClusterStatus;
    } catch {
      return null;
    }
  }

  /**
   * Retrieves all currently active cluster statuses from Redis.
   */
  async getAllClusters(): Promise<ClusterStatus[]> {
    const keys = await this.redis.keys(`${this.keyPrefix}*`);
    if (keys.length === 0) return [];

    const values = await this.redis.mget(...keys);
    const clusters: ClusterStatus[] = [];

    for (const raw of values) {
      if (!raw) continue;
      try {
        clusters.push(JSON.parse(raw) as ClusterStatus);
      } catch {
        // Skip corrupted entries
      }
    }

    return clusters.sort((a, b) => a.clusterId - b.clusterId);
  }

  /**
   * Calculates aggregated metrics across all active clusters.
   */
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

  /**
   * Deletes this cluster's status entry upon clean shutdown.
   */
  async unregister(clusterId: number): Promise<void> {
    this.stopHeartbeat();
    await this.redis.del(`${this.keyPrefix}${clusterId}`);
  }
}
