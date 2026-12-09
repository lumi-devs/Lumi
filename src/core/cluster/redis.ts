import { logger } from "@lumi/observability";
import { createRedisClient, type Redis } from "@lumi/redis";
import { redisOptionsFromEnv } from "../redis.js";

let shared: Redis | null = null;

export function getSharedRedisClient(): Redis {
  if (!shared) {
    shared = createRedisClient(redisOptionsFromEnv(process.env));
    shared.on("error", (error) =>
      logger.error("Shared coordination Redis error", { error }),
    );
  }
  return shared;
}

export async function closeSharedRedisClient(): Promise<void> {
  const client = shared;
  shared = null;
  if (client) await client.quit().catch(() => undefined);
}
