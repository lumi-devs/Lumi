import { randomUUID } from "node:crypto";
import type { ModuleLoader } from "@lumi/module-runtime";
import type { Logger } from "@lumi/observability";
import { resolveClusterId } from "@lumi/scheduler";
import type { Client, Guild } from "discord.js";
import { getSharedRedisClient } from "./cluster/redis.js";
import { type CommandRegistry, commandPayloadForGuild } from "./modules.js";

const GuildBatchSize = 10;
const MaxGuildCommands = 100;
const MaxGlobalCommands = 100;
const DefaultLockTtlMs = 30_000;
const DefaultMinSyncIntervalMs = 5_000;
const MaxTrackedGuilds = 50_000;
const LockKeyPrefix = "lumi:command-sync";
const ReleaseLockScript =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export interface CommandSyncRedis {
  set(
    key: string,
    value: string,
    mode: "PX",
    ttlMs: number,
    nx: "NX",
  ): Promise<string | null>;
  eval(
    script: string,
    numKeys: number,
    key: string,
    token: string,
  ): Promise<unknown>;
}

export interface CommandSyncOptions {
  client: Client;
  registry: CommandRegistry;
  moduleLoader: Pick<ModuleLoader, "isEnabled">;
  logger: Logger;
  /** Coordination Redis. Defaults to the shared lazy client. */
  redis?: CommandSyncRedis;
  /** Cluster id that owns global command registration. Defaults to env. */
  clusterId?: number;
  /** Shards owned by this process. Defaults to `client.shard.ids`. */
  shardIds?: readonly number[];
  lockTtlMs?: number;
  minSyncIntervalMs?: number;
}

export type SyncGuildCommands = (guildId: string) => Promise<void>;

export interface CommandSync {
  registerGuild(guild: Guild): Promise<void>;
  syncGuild: SyncGuildCommands;
  syncAll(): Promise<void>;
  removeGuild(guildId: string): void;
}

interface SyncSummary {
  guilds: number;
  owned: number;
  registered: number;
  skipped: number;
  failed: number;
  globalCleared: boolean;
}

function guildShardId(guildId: string, totalShards: number): number {
  if (totalShards <= 1) return 0;
  try {
    return Number((BigInt(guildId) >> 22n) % BigInt(totalShards));
  } catch {
    return 0;
  }
}

export function createCommandSync(options: CommandSyncOptions): CommandSync {
  const { client, registry, moduleLoader, logger } = options;
  const pendingSyncs = new Map<string, Promise<void>>();
  const lastSyncTime = new Map<string, number>();
  const clusterId = options.clusterId ?? resolveClusterId();
  const lockTtlMs = options.lockTtlMs ?? DefaultLockTtlMs;
  const minSyncIntervalMs =
    options.minSyncIntervalMs ?? DefaultMinSyncIntervalMs;
  const ownedShards = new Set<number>(
    options.shardIds ?? client.shard?.ids ?? [0],
  );
  const totalShards = Math.max(1, client.shard?.count ?? 1);

  function redis(): CommandSyncRedis {
    return options.redis ?? getSharedRedisClient();
  }

  function ownsGuild(guild: Pick<Guild, "id" | "shardId">): boolean {
    const shardId =
      typeof guild.shardId === "number"
        ? guild.shardId
        : guildShardId(guild.id, totalShards);
    return ownedShards.has(shardId);
  }

  async function withLock<T>(
    scope: string,
    action: () => Promise<T>,
  ): Promise<T | null> {
    const fullKey = `${LockKeyPrefix}:${scope}`;
    const token = randomUUID();
    let acquired: string | null;
    try {
      acquired = await redis().set(
        fullKey,
        token,
        "PX",
        lockTtlMs,
        "NX",
      );
    } catch (error) {
      logger.error("Command sync lock acquisition failed", { scope, error });
      return null;
    }
    if (acquired !== "OK") {
      logger.debug("Skipping command sync; another replica owns the lock", {
        scope,
      });
      return null;
    }
    try {
      return await action();
    } finally {
      await redis()
        .eval(ReleaseLockScript, 1, fullKey, token)
        .catch((error) =>
          logger.error("Command sync lock release failed", { scope, error }),
        );
    }
  }

  function trimLastSyncTimes(now: number): void {
    if (lastSyncTime.size < MaxTrackedGuilds) return;
    const cutoff = now - minSyncIntervalMs;
    for (const [id, time] of lastSyncTime) {
      if (time <= cutoff) lastSyncTime.delete(id);
    }
    while (lastSyncTime.size >= MaxTrackedGuilds) {
      const oldest = lastSyncTime.keys().next().value;
      if (oldest === undefined) return;
      lastSyncTime.delete(oldest);
    }
  }

  async function writeGuildCommands(guild: Guild): Promise<true> {
    const payload = commandPayloadForGuild(registry, moduleLoader, guild.id);
    if (payload.length > MaxGuildCommands) {
      logger.warn("Guild command payload exceeds the Discord limit", {
        guildId: guild.id,
        requested: payload.length,
        limit: MaxGuildCommands,
      });
      payload.length = MaxGuildCommands;
    }
    try {
      await guild.commands.set(payload);
      logger.info("Registered commands in guild", {
        guildId: guild.id,
        commands: payload.length,
      });
    } catch (error) {
      logger.error("Failed to register commands", { guildId: guild.id, error });
      throw error;
    }
    return true;
  }

  async function registerGuild(guild: Guild): Promise<void> {
    if (!ownsGuild(guild)) {
      logger.debug("Skipping guild command registration for a foreign shard", {
        guildId: guild.id,
      });
      return;
    }
    await withLock(`guild:${guild.id}`, () => writeGuildCommands(guild));
  }

  async function syncGuildOnce(guildId: string): Promise<boolean> {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || !ownsGuild(guild)) return false;

    const now = Date.now();
    const last = lastSyncTime.get(guildId) ?? 0;
    if (now - last < minSyncIntervalMs) return false;

    trimLastSyncTimes(now);
    lastSyncTime.set(guildId, now);
    const ran = await withLock(`guild:${guildId}`, () =>
      writeGuildCommands(guild),
    );
    return ran === true;
  }

  async function syncGuild(guildId: string): Promise<void> {
    const existing = pendingSyncs.get(guildId);
    if (existing) return existing;

    const promise = syncGuildOnce(guildId)
      .then(() => undefined)
      .catch((error) => {
        logger.error("Guild command sync failed", { guildId, error });
      })
      .finally(() => {
        pendingSyncs.delete(guildId);
      });
    pendingSyncs.set(guildId, promise);
    return promise;
  }

  async function syncGlobalCommands(summary: SyncSummary): Promise<void> {
    if (clusterId !== 0 || !ownedShards.has(0)) return;

    if (registry.size > MaxGlobalCommands) {
      logger.warn("Command registry exceeds the Discord global limit", {
        commands: registry.size,
        limit: MaxGlobalCommands,
      });
    }

    // Command enablement is per guild, so the desired global set is empty. Only
    // the designated replica clears stale rows left by older deployments.
    await withLock("global", async () => {
      if (!client.application) return;
      try {
        const globalCommands = await client.application.commands.fetch();
        if (globalCommands.size > 0) {
          await client.application.commands.set([]);
          summary.globalCleared = true;
          logger.info("Cleared duplicate global application commands", {
            clearedCount: globalCommands.size,
          });
        }
      } catch (error) {
        logger.error("Failed to clear global commands", { error });
      }
    });
  }

  async function syncAll(): Promise<void> {
    const summary: SyncSummary = {
      guilds: client.guilds.cache.size,
      owned: 0,
      registered: 0,
      skipped: 0,
      failed: 0,
      globalCleared: false,
    };

    await syncGlobalCommands(summary);

    const ownedGuildIds: string[] = [];
    for (const guild of client.guilds.cache.values()) {
      if (ownsGuild(guild)) ownedGuildIds.push(guild.id);
    }
    summary.owned = ownedGuildIds.length;
    summary.skipped = summary.guilds - summary.owned;

    for (
      let index = 0;
      index < ownedGuildIds.length;
      index += GuildBatchSize
    ) {
      const batch = ownedGuildIds.slice(index, index + GuildBatchSize);
      await Promise.all(
        batch.map(async (guildId) => {
          try {
            const ran = await syncGuildOnce(guildId);
            if (ran) summary.registered += 1;
          } catch (error) {
            summary.failed += 1;
            logger.error("Guild command sync failed", { guildId, error });
          }
        }),
      );
    }

    logger.info("Command sync complete", summary);
  }

  function removeGuild(guildId: string): void {
    pendingSyncs.delete(guildId);
    lastSyncTime.delete(guildId);
  }

  return { registerGuild, syncGuild, syncAll, removeGuild };
}
