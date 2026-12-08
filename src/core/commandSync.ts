import type { ModuleLoader } from "@lumi/module-runtime";
import type { Logger } from "@lumi/observability";
import type { Client, Guild } from "discord.js";
import { type CommandRegistry, commandPayloadForGuild } from "./modules.js";

const GuildBatchSize = 10;

export interface CommandSyncOptions {
  client: Client;
  registry: CommandRegistry;
  moduleLoader: Pick<ModuleLoader, "isEnabled">;
  logger: Logger;
}

export type SyncGuildCommands = (guildId: string) => Promise<void>;

export interface CommandSync {
  registerGuild(guild: Guild): Promise<void>;
  syncGuild: SyncGuildCommands;
  syncAll(): Promise<void>;
  removeGuild(guildId: string): void;
}

export function createCommandSync(options: CommandSyncOptions): CommandSync {
  const { client, registry, moduleLoader, logger } = options;
  const pendingSyncs = new Map<string, Promise<void>>();
  const lastSyncTime = new Map<string, number>();
  const MinSyncIntervalMs = 5000;

  async function registerGuild(guild: Guild): Promise<void> {
    const payload = commandPayloadForGuild(registry, moduleLoader, guild.id);
    try {
      await guild.commands.set(payload);
      logger.info("Registered commands in guild", {
        guildId: guild.id,
        commands: payload.length,
      });
    } catch (error) {
      logger.error("Failed to register commands", { guildId: guild.id, error });
    }
  }

  async function syncGuild(guildId: string): Promise<void> {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;

    const existing = pendingSyncs.get(guildId);
    if (existing) return existing;

    const now = Date.now();
    if (lastSyncTime.size > 500) {
      const cutoff = now - MinSyncIntervalMs;
      for (const [id, time] of lastSyncTime) {
        if (time < cutoff) lastSyncTime.delete(id);
      }
    }
    const last = lastSyncTime.get(guildId) ?? 0;
    if (now - last < MinSyncIntervalMs) {
      const waitMs = MinSyncIntervalMs - (now - last);
      const { promise: delayPromise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, waitMs);
      const promise = delayPromise
        .then(async () => {
          const currentGuild = client.guilds.cache.get(guildId);
          if (!currentGuild) return;
          lastSyncTime.set(guildId, Date.now());
          await registerGuild(currentGuild);
        })
        .finally(() => {
          pendingSyncs.delete(guildId);
        });
      pendingSyncs.set(guildId, promise);
      return promise;
    }

    lastSyncTime.set(guildId, now);
    const promise = registerGuild(guild).finally(() => {
      pendingSyncs.delete(guildId);
    });
    pendingSyncs.set(guildId, promise);
    return promise;
  }

  async function clearGlobalCommands(): Promise<void> {
    if (!client.application) return;
    try {
      const globalCmds = await client.application.commands.fetch();
      if (globalCmds.size > 0) {
        await client.application.commands.set([]);
        logger.info("Cleared duplicate global application commands", {
          clearedCount: globalCmds.size,
        });
      }
    } catch (error) {
      logger.error("Failed to clear global commands", { error });
    }
  }

  async function syncAll(): Promise<void> {
    await clearGlobalCommands();
    const guildIds = Array.from(client.guilds.cache.keys());
    for (let index = 0; index < guildIds.length; index += GuildBatchSize) {
      await Promise.all(
        guildIds
          .slice(index, index + GuildBatchSize)
          .map((guildId) => syncGuild(guildId)),
      );
    }
  }
  function removeGuild(guildId: string): void {
    pendingSyncs.delete(guildId);
    lastSyncTime.delete(guildId);
  }

  return { registerGuild, syncGuild, syncAll, removeGuild };
}
