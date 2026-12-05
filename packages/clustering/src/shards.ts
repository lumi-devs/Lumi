/**
 * Shard and cluster allocation algorithms for Discord Gateway large bot sharding (LBS).
 */

/**
 * Calculates which shard owns a guild snowflake.
 * Formula: (BigInt(guildId) >> 22n) % BigInt(totalShards)
 */
export function getShardForGuild(guildId: string, totalShards: number): number {
  if (totalShards <= 1) return 0;
  const snowflake = BigInt(guildId);
  const shard = Number((snowflake >> 22n) % BigInt(totalShards));
  return shard < 0 ? shard + totalShards : shard;
}

/**
 * Calculates which cluster owns a shard ID.
 */
export function getClusterForShard(
  shardId: number,
  shardsPerCluster: number,
): number {
  if (shardsPerCluster <= 0) return 0;
  return Math.floor(shardId / shardsPerCluster);
}

/**
 * Calculates which cluster owns a guild snowflake directly.
 */
export function getClusterForGuild(
  guildId: string,
  totalShards: number,
  shardsPerCluster: number,
): number {
  const shardId = getShardForGuild(guildId, totalShards);
  return getClusterForShard(shardId, shardsPerCluster);
}

/**
 * Returns the array of shard IDs allocated to a specific cluster ID.
 */
export function getShardListForCluster(
  clusterId: number,
  totalShards: number,
  shardsPerCluster: number,
): number[] {
  if (totalShards <= 0 || shardsPerCluster <= 0) return [0];
  const start = clusterId * shardsPerCluster;
  const end = Math.min(start + shardsPerCluster, totalShards);
  if (start >= totalShards) return [];

  const shards: number[] = [];
  for (let i = start; i < end; i++) {
    shards.push(i);
  }
  return shards;
}

/**
 * Calculates identify concurrency buckets for a list of shards according to Discord's
 * Large Bot Sharding rules (bucket = shardId % maxConcurrency).
 */
export function calculateConcurrencyBuckets(
  shardIds: number[],
  maxConcurrency = 1,
): Map<number, number[]> {
  const buckets = new Map<number, number[]>();
  const concurrency = Math.max(1, maxConcurrency);

  for (let i = 0; i < concurrency; i++) {
    buckets.set(i, []);
  }

  for (const shardId of shardIds) {
    const bucketId = shardId % concurrency;
    const bucket = buckets.get(bucketId);
    if (bucket) {
      bucket.push(shardId);
    }
  }

  return buckets;
}

/**
 * Parses raw shard list strings (e.g. "0,1,2,3", "0-9", "0-4,10-14") or arrays into a clean sorted array of shard IDs.
 */
export function parseShardList(
  raw: string | number[] | undefined,
  totalShards = 1,
): number[] {
  if (!raw) {
    return Array.from({ length: Math.max(1, totalShards) }, (_, i) => i);
  }

  if (Array.isArray(raw)) {
    return Array.from(
      new Set(raw.filter((n) => typeof n === "number" && n >= 0)),
    ).sort((a, b) => a - b);
  }

  const result = new Set<number>();
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    if (part.includes("-")) {
      const [startStr, endStr] = part.split("-");
      const start = Number.parseInt(startStr?.trim() ?? "", 10);
      const end = Number.parseInt(endStr?.trim() ?? "", 10);
      if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end) {
        for (let i = start; i <= end; i++) {
          if (i >= 0 && i < totalShards) result.add(i);
        }
      }
    } else {
      const num = Number.parseInt(part, 10);
      if (!Number.isNaN(num) && num >= 0 && num < totalShards) {
        result.add(num);
      }
    }
  }

  const sorted = Array.from(result).sort((a, b) => a - b);
  return sorted.length > 0 ? sorted : [0];
}
