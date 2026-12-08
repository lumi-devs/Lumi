function assertShardCount(totalShards: number): number {
  return Number.isInteger(totalShards) && totalShards > 1 ? totalShards : 1;
}

export function getShardListForCluster(
  clusterId: number,
  totalShards: number,
  shardsPerCluster: number,
): number[] {
  if (totalShards <= 0 || shardsPerCluster <= 0) return [0];
  const start = clusterId * shardsPerCluster;
  if (start >= totalShards) return [];
  const end = Math.min(start + shardsPerCluster, totalShards);

  const shards: number[] = [];
  for (let shardId = start; shardId < end; shardId++) {
    shards.push(shardId);
  }
  return shards;
}

export function parseShardList(
  raw: string | number[] | undefined,
  totalShards = 1,
): number[] {
  const total = assertShardCount(totalShards);
  if (!raw) {
    return Array.from({ length: total }, (_, shardId) => shardId);
  }

  if (Array.isArray(raw)) {
    return Array.from(
      new Set(raw.filter((shardId) => Number.isInteger(shardId) && shardId >= 0)),
    ).sort((left, right) => left - right);
  }

  const shards = new Set<number>();
  for (const part of raw.split(",")) {
    const range = part.trim();
    if (range.length === 0) continue;
    const separator = range.indexOf("-");
    if (separator === -1) {
      const shardId = Number.parseInt(range, 10);
      if (shardId >= 0 && shardId < total) shards.add(shardId);
      continue;
    }
    const start = Number.parseInt(range.slice(0, separator), 10);
    const end = Number.parseInt(range.slice(separator + 1), 10);
    if (Number.isNaN(start) || Number.isNaN(end) || start > end) continue;
    for (let shardId = Math.max(0, start); shardId <= end && shardId < total; shardId++) {
      shards.add(shardId);
    }
  }

  const sorted = Array.from(shards).sort((left, right) => left - right);
  return sorted.length > 0 ? sorted : [0];
}
