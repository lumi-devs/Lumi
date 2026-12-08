import type { ModuleLoader } from "@lumi/module-runtime";
import type { Logger } from "@lumi/observability";
import { isBotOwner, setApplicationOwnerIds } from "@lumi/permits";
import type { DistributedScheduler } from "@lumi/scheduler";
import type { Client, Guild } from "discord.js";
import { isBlocked, isGuildBlacklisted } from "./blacklist.js";
import type { CommandSync } from "./commandSync.js";
import type { BotServices } from "./contracts.js";
import {
  type BotInteraction,
  handleInteraction,
  type PermitPanelLike,
} from "./dispatch.js";
import type { ErrorStore } from "./errorStore.js";
import type { GuildSync } from "./guildSync.js";
import type { CommandRegistry, ComponentRegistry } from "./modules.js";
import { handlePrefixMessage, resolvePrefix } from "./prefix.js";

export interface ClientEventsOptions {
  readonly client: Client;
  readonly registry: CommandRegistry;
  readonly components?: ComponentRegistry;
  readonly moduleLoader: ModuleLoader;
  readonly services: BotServices;
  readonly logger: Logger;
  readonly errorStore: ErrorStore;
  readonly commandSync: CommandSync;
  readonly guildSync: GuildSync;
  readonly scheduler: DistributedScheduler;
  readonly trackModuleTask?: (
    moduleName: string,
    promise: Promise<unknown>,
  ) => void;
  readonly onReady?: () => Promise<void>;
  readonly createPermitPanel: (
    guildId: string,
    interaction: BotInteraction,
  ) => PermitPanelLike;
  readonly handleComponentInteraction?: (
    interaction: BotInteraction,
    services: BotServices,
  ) => Promise<boolean>;
}

export function registerClientEvents(options: ClientEventsOptions): void {
  const {
    client,
    registry,
    components,
    moduleLoader,
    services,
    logger,
    errorStore,
    commandSync,
    guildSync,
    scheduler,
    trackModuleTask,
    onReady,
    createPermitPanel,
    handleComponentInteraction,
  } = options;

  client.on("interactionCreate", async (interaction) => {
    await handleInteraction(interaction, {
      client,
      registry,
      components,
      moduleLoader,
      services,
      logger,
      errorStore,
      trackModuleTask,
      createPermitPanel,
      handleComponentInteraction,
    });
  });

  client.on("messageCreate", async (message) => {
    if (!message.inGuild() || message.author.bot) return;
    const prefix = await resolvePrefix(client, services, message);
    if (!prefix) return;
    if (
      !isBotOwner(message.author.id) &&
      (await isBlocked(
        services.prisma,
        services.db.cache,
        message.guildId,
        message.author.id,
      ))
    ) {
      return;
    }
    await handlePrefixMessage(message, {
      client,
      registry,
      moduleLoader,
      logger,
      services,
      errorStore,
      resolvedPrefix: prefix,
    });
  });

  client.on("guildCreate", async (guild: Guild) => {
    if (
      await isGuildBlacklisted(
        services.prisma,
        services.db.cache,
        guild.id,
      )
    ) {
      await guild.leave().catch(() => undefined);
      return;
    }
    await guildSync.syncRecord(guild);
    await guildSync.syncModules(guild.id);
    await commandSync.syncGuild(guild.id);
  });

  client.on("guildDelete", async (guild: Guild) => {
    commandSync.removeGuild(guild.id);
    await guildSync.markLeft(guild.id);
  });

  client.on("shardError", (error, shardId) => {
    logger.error("Shard error", { shardId, error });
    void errorStore
      ?.record({ error, source: `shard:${shardId}` })
      .catch(() => undefined);
  });

  client.on("shardDisconnect", (closeEvent, shardId) => {
    logger.warn("Shard disconnected", {
      shardId,
      code: closeEvent.code,
      reason: closeEvent.reason,
      wasClean: closeEvent.wasClean,
    });
  });

  client.on("shardReconnecting", (shardId) => {
    logger.warn("Shard reconnecting", { shardId });
  });

  client.on("shardResume", (shardId, replayedEvents) => {
    logger.info("Shard resumed", { shardId, replayedEvents });
  });

  client.once("clientReady", async () => {
    try {
      const app = await client.application?.fetch();
      const owner = app?.owner;
      if (owner) {
        const ids =
          "members" in owner ? Array.from(owner.members.keys()) : [owner.id];
        setApplicationOwnerIds(ids);
      }
    } catch (error) {
      logger.warn("Failed to fetch Discord application owner", { error });
    }
    const guilds = Array.from(client.guilds.cache.values());
    for (const guild of guilds) {
      try {
        await guildSync.syncRecord(guild);
      } catch (error) {
        logger.error("Failed to sync guild on ready", {
          guildId: guild.id,
          error,
        });
      }
    }
    try {
      // One batched re-seed (not a per-guild sweep) so guilds that joined
      // while the bot was offline start enabled.
      await guildSync.seedModuleEnablement(
        moduleLoader.listAll().map((module) => module.manifest.name),
      );
    } catch (error) {
      logger.error("Failed to seed module enablement on ready", { error });
    }
    try {
      await commandSync.syncAll();
    } catch (error) {
      logger.error("Failed to sync commands on ready", { error });
    }
    try {
      await scheduler.start();
    } catch (error) {
      logger.error("Failed to start scheduler on ready", { error });
    }
    if (onReady) {
      try {
        await onReady();
      } catch (error) {
        logger.error("Failed to run module onReady hooks", { error });
      }
    }
  });
}
