import { type ModuleServices, mapWithConcurrency } from "@lumi/module-kit";
import type { Guild } from "discord.js";
import { getTempVcConfigWithGenerators, isModuleEnabled } from "./config.js";
import { deleteGuildTempChannels, reconcileGuildTempChannels } from "./panel.js";

const ReconcileConcurrency = 4;

export async function reconcileGuild(
  services: ModuleServices,
  guild: Guild,
): Promise<void> {
  if (!isModuleEnabled(services, guild.id)) return;
  const { config } = await getTempVcConfigWithGenerators(services, guild.id);
  const summary = await reconcileGuildTempChannels(
    services,
    guild.id,
    config,
  );
  if (summary.removed > 0 || summary.healed > 0) {
    services.observability?.logger?.info?.("tempvc reconcile", {
      guildId: guild.id,
      ...summary,
    });
  }
}

export async function reconcileAllGuilds(
  services: ModuleServices,
): Promise<void> {
  const guilds = [...services.client.guilds.cache.values()];
  await mapWithConcurrency(guilds, ReconcileConcurrency, async (guild) => {
    await reconcileGuild(services, guild).catch((error) =>
      services.observability?.logger?.warn?.("tempvc reconcile failed", {
        guildId: guild.id,
        error,
      }),
    );
  });
}

export async function cleanupGuild(
  services: ModuleServices,
  guildId: string,
): Promise<void> {
  const removed = await deleteGuildTempChannels(services, guildId);
  if (removed > 0) {
    services.observability?.logger?.info?.("tempvc guild cleanup", {
      guildId,
      removed,
    });
  }
}
