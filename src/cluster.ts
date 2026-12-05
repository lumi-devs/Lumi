#!/usr/bin/env bun
/**
 * Devious Cluster Orchestrator for Lumi v2.
 * Coordinates multi-process cluster workers, Discord Large Bot Sharding (LBS),
 * concurrency bucket identify pacing, and worker supervision.
 */

import { type ChildProcess, spawn } from "node:child_process";
import {
  calculateConcurrencyBuckets,
  getShardListForCluster,
} from "@lumi/clustering";
import { logger } from "@lumi/foundation";

interface GatewayBotResponse {
  url: string;
  shards: number;
  session_start_limit: {
    total: number;
    remaining: number;
    reset_after: number;
    max_concurrency: number;
  };
}

interface ClusterWorker {
  id: number;
  shards: number[];
  process: ChildProcess | null;
  respawns: number;
  lastSpawnTime: number;
  status: "spawning" | "running" | "crashed" | "stopped";
}

export class DeviousOrchestrator {
  private readonly token: string;
  private totalShards = 1;
  private shardsPerCluster = 25;
  private maxConcurrency = 1;
  private spawnDelayMs = 5300; // Discord identify rate-limit safety delay
  private readonly workers = new Map<number, ClusterWorker>();
  private isShuttingDown = false;

  constructor(options: {
    token: string;
    totalShards?: number;
    shardsPerCluster?: number;
    maxConcurrency?: number;
    spawnDelayMs?: number;
  }) {
    this.token = options.token;
    if (options.totalShards) this.totalShards = options.totalShards;
    if (options.shardsPerCluster)
      this.shardsPerCluster = options.shardsPerCluster;
    if (options.maxConcurrency) this.maxConcurrency = options.maxConcurrency;
    if (options.spawnDelayMs) this.spawnDelayMs = options.spawnDelayMs;
  }

  /**
   * Fetches gateway recommendations from Discord API.
   */
  async fetchGatewayBot(): Promise<GatewayBotResponse | null> {
    try {
      const response = await fetch("https://discord.com/api/v10/gateway/bot", {
        headers: {
          Authorization: `Bot ${this.token}`,
          "User-Agent": "Lumi (https://github.com/lumi-devs/Lumi, 2.0.0)",
        },
      });

      if (!response.ok) {
        logger.warn(
          `Failed to fetch /gateway/bot (HTTP ${response.status}), falling back to configured shards.`,
        );
        return null;
      }

      return (await response.json()) as GatewayBotResponse;
    } catch (error) {
      logger.warn("Network error fetching /gateway/bot", { error });
      return null;
    }
  }

  /**
   * Initializes shard counts and cluster distribution.
   */
  async initialize(): Promise<void> {
    const gateway = await this.fetchGatewayBot();
    if (gateway) {
      if (!process.env.TOTAL_SHARDS && !process.env.SHARD_COUNT) {
        this.totalShards = Math.max(1, gateway.shards);
      }
      this.maxConcurrency = Math.max(
        1,
        gateway.session_start_limit.max_concurrency,
      );
      logger.info("Discord Gateway recommendation received", {
        recommendedShards: gateway.shards,
        maxConcurrency: this.maxConcurrency,
        sessionRemaining: gateway.session_start_limit.remaining,
      });
    }

    const totalClusters = Math.ceil(this.totalShards / this.shardsPerCluster);

    for (let clusterId = 0; clusterId < totalClusters; clusterId++) {
      const shards = getShardListForCluster(
        clusterId,
        this.totalShards,
        this.shardsPerCluster,
      );
      if (shards.length > 0) {
        this.workers.set(clusterId, {
          id: clusterId,
          shards,
          process: null,
          respawns: 0,
          lastSpawnTime: 0,
          status: "stopped",
        });
      }
    }

    logger.info("Cluster distribution planned", {
      totalShards: this.totalShards,
      totalClusters: this.workers.size,
      shardsPerCluster: this.shardsPerCluster,
      maxConcurrency: this.maxConcurrency,
    });
  }

  /**
   * Spawns clusters respecting Discord's identify rate-limit concurrency buckets.
   */
  async start(): Promise<void> {
    this.registerSignalHandlers();

    // Group shards into concurrency buckets
    const allShardIds: number[] = [];
    for (const worker of this.workers.values()) {
      allShardIds.push(...worker.shards);
    }
    const buckets = calculateConcurrencyBuckets(
      allShardIds,
      this.maxConcurrency,
    );

    logger.info(
      `Starting orchestrator across ${buckets.size} identify concurrency buckets...`,
    );

    // Map each bucket to the workers that contain shards for that bucket
    const bucketPromises = Array.from(buckets.entries()).map(
      async ([_bucketId, bucketShardIds]) => {
        // Collect workers in this bucket in order
        const workerSet = new Set<number>();
        for (const shardId of bucketShardIds) {
          const clusterId = Math.floor(shardId / this.shardsPerCluster);
          workerSet.add(clusterId);
        }

        for (const clusterId of workerSet) {
          if (this.isShuttingDown) break;
          const worker = this.workers.get(clusterId);
          if (worker && worker.status === "stopped") {
            await this.spawnWorker(worker);
            // Delay before spawning next cluster in the same bucket
            await new Promise((resolve) =>
              setTimeout(resolve, this.spawnDelayMs),
            );
          }
        }
      },
    );

    // Launch all buckets in parallel
    await Promise.all(bucketPromises);
    logger.info("All clusters spawned successfully by Devious Orchestrator!");
  }

  /**
   * Spawns a single cluster worker child process.
   */
  private async spawnWorker(worker: ClusterWorker): Promise<void> {
    worker.status = "spawning";
    worker.lastSpawnTime = Date.now();

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CLUSTER_ID: String(worker.id),
      LUMI_CLUSTER_ID: String(worker.id),
      SHARDS: worker.shards.join(","),
      TOTAL_SHARDS: String(this.totalShards),
      SHARD_COUNT: String(this.totalShards),
      SHARDS_PER_CLUSTER: String(this.shardsPerCluster),
      TOTAL_CLUSTERS: String(this.workers.size),
    };

    logger.info(
      `[Orchestrator] Spawning Cluster ${worker.id} (shards: [${worker.shards.join(", ")}])...`,
    );

    const child = spawn("bun", ["src/index.ts"], {
      env,
      stdio: "inherit",
      cwd: process.cwd(),
    });

    worker.process = child;
    worker.status = "running";

    child.on("exit", (code, signal) => {
      worker.process = null;
      if (this.isShuttingDown) {
        worker.status = "stopped";
        return;
      }

      worker.status = "crashed";
      logger.error(
        `[Orchestrator] Cluster ${worker.id} exited (code: ${code}, signal: ${signal})`,
      );

      // Supervise & auto-respawn with backoff
      this.handleClusterCrash(worker);
    });
  }

  /**
   * Handles cluster crash and restarts with backoff.
   */
  private handleClusterCrash(worker: ClusterWorker): void {
    if (this.isShuttingDown) return;

    worker.respawns++;
    const uptimeMs = Date.now() - worker.lastSpawnTime;
    // If it ran stably for more than 5 minutes, reset respawn counter
    if (uptimeMs > 300_000) {
      worker.respawns = 1;
    }

    const backoffMs = Math.min(30_000, 2000 * 1.5 ** (worker.respawns - 1));
    logger.warn(
      `[Orchestrator] Scheduling respawn for Cluster ${worker.id} in ${backoffMs}ms (attempt #${worker.respawns})...`,
    );

    setTimeout(() => {
      if (!this.isShuttingDown && worker.status === "crashed") {
        void this.spawnWorker(worker);
      }
    }, backoffMs);
  }

  /**
   * Performs graceful rolling restarts across all clusters.
   */
  async rollingRestart(delayBetweenClustersMs = 10_000): Promise<void> {
    logger.info(
      "[Orchestrator] Initiating rolling restart across all clusters...",
    );
    for (const worker of this.workers.values()) {
      if (this.isShuttingDown) break;
      logger.info(`[Orchestrator] Rolling restarting Cluster ${worker.id}...`);
      if (worker.process) {
        worker.process.kill("SIGTERM");
        // Wait for process to exit and respawn
        await new Promise((resolve) =>
          setTimeout(resolve, delayBetweenClustersMs),
        );
      }
    }
    logger.info("[Orchestrator] Rolling restart completed!");
  }

  /**
   * Graceful shutdown of orchestrator and all managed clusters.
   */
  async shutdown(): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    logger.info("[Orchestrator] Shutting down all clusters...");

    const killPromises = Array.from(this.workers.values()).map(
      async (worker) => {
        if (worker.process) {
          worker.process.kill("SIGTERM");
          // Wait up to 10 seconds for clean exit before SIGKILL
          await Promise.race([
            new Promise((resolve) => worker.process?.once("exit", resolve)),
            new Promise((resolve) => setTimeout(resolve, 10_000)),
          ]);
          if (worker.process) {
            worker.process.kill("SIGKILL");
          }
        }
      },
    );

    await Promise.all(killPromises);
    logger.info("[Orchestrator] All clusters stopped. Exiting.");
  }

  private registerSignalHandlers(): void {
    const handleSignal = (sig: string) => {
      logger.info(
        `[Orchestrator] Received ${sig}, initiating graceful shutdown...`,
      );
      void this.shutdown().then(() => process.exit(0));
    };

    process.once("SIGINT", () => handleSignal("SIGINT"));
    process.once("SIGTERM", () => handleSignal("SIGTERM"));
  }
}

// CLI entry point
async function run(): Promise<void> {
  const token = process.env.BOT_TOKEN;
  if (!token) {
    logger.error(
      "BOT_TOKEN environment variable is required to run cluster orchestrator.",
    );
    process.exit(1);
  }

  const args = process.argv.slice(2);
  let totalShards = process.env.TOTAL_SHARDS
    ? Number.parseInt(process.env.TOTAL_SHARDS, 10)
    : undefined;
  let shardsPerCluster = process.env.SHARDS_PER_CLUSTER
    ? Number.parseInt(process.env.SHARDS_PER_CLUSTER, 10)
    : 25;
  let maxConcurrency = process.env.MAX_CONCURRENCY
    ? Number.parseInt(process.env.MAX_CONCURRENCY, 10)
    : undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--shards" && args[i + 1]) {
      totalShards = Number.parseInt(args[++i]!, 10);
    } else if (arg === "--shards-per-cluster" && args[i + 1]) {
      shardsPerCluster = Number.parseInt(args[++i]!, 10);
    } else if (arg === "--concurrency" && args[i + 1]) {
      maxConcurrency = Number.parseInt(args[++i]!, 10);
    }
  }

  const orchestrator = new DeviousOrchestrator({
    token,
    totalShards,
    shardsPerCluster,
    maxConcurrency,
  });

  await orchestrator.initialize();
  await orchestrator.start();
}

if (import.meta.main) {
  run().catch((error) => {
    logger.error("Fatal error in cluster orchestrator", { error });
    process.exit(1);
  });
}
