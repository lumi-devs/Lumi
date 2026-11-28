import { LavalinkManager, type Player } from "lavalink-client";
import type { Client } from "discord.js";
import { FilterPresets, type FilterPresetName } from "@lumi/audio";
import { getVoicePlayer } from "./service.js";

let lavalinkManager: LavalinkManager | null = null;
let isConnected = false;

export function isLavalinkAvailable(): boolean {
  if (!isConnected || !lavalinkManager) return false;
  return [...lavalinkManager.nodeManager.nodes.values()].some((n) => n.connected);
}

export function initLavalink(client: Client): LavalinkManager {
  if (lavalinkManager) return lavalinkManager;

  const host = process.env.LAVALINK_HOST ?? "127.0.0.1";
  const port = Number(process.env.LAVALINK_PORT ?? 2333);
  const password = process.env.LAVALINK_PASSWORD ?? "youshallnotpass";
  const secure = process.env.LAVALINK_SECURE === "true";

  lavalinkManager = new LavalinkManager({
    nodes: [
      {
        id: "primary-node",
        host,
        port,
        authorization: password,
        secure,
        retryAmount: 10,
        retryDelay: 3_000,
        requestSignalTimeoutMS: 8_000,
      },
    ],
    client: {
      id: client.user?.id ?? process.env.DISCORD_CLIENT_ID ?? "lumi-audio",
      username: client.user?.username ?? "Lumi",
    },
    sendToShard: (guildId, payload) => {
      const guild = client.guilds.cache.get(guildId);
      if (guild) {
        guild.shard.send(payload);
      }
    },
    autoSkip: true,
    autoSkipOnResolveError: true,
    emitNewSongsOnly: true,
    playerOptions: {
      defaultSearchPlatform: "ytsearch",
      onDisconnect: {
        autoReconnect: true,
        destroyPlayer: false,
      },
    },
  });

  lavalinkManager.nodeManager.on("connect", (node) => {
    isConnected = true;
    console.log(`[lavalink] Node "${node.options.id}" connected at ${node.options.host}:${node.options.port}`);
  });

  lavalinkManager.nodeManager.on("disconnect", (node, reason) => {
    isConnected = false;
    console.warn(`[lavalink] Node "${node.options.id}" disconnected:`, reason);
  });

  lavalinkManager.nodeManager.on("error", (node, error) => {
    console.error(`[lavalink] Node "${node.options.id}" error:`, error.message);
  });

  lavalinkManager.on("trackEnd", (player) => {
    const vp = getVoicePlayer(player.guildId);
    void vp.handleTrackEnd();
  });

  lavalinkManager.on("trackError", (player, _track, payload) => {
    console.error(`[lavalink:${player.guildId}] Track error:`, payload);
    const vp = getVoicePlayer(player.guildId);
    void vp.handleTrackEnd();
  });

  // Forward Discord raw voice gateway packets to Lavalink
  client.on("raw", (data: unknown) => {
    lavalinkManager?.sendRawData(data as never);
  });

  if (client.user) {
    void lavalinkManager.init({
      id: client.user.id,
      username: client.user.username,
    });
  } else {
    client.once("clientReady", () => {
      if (client.user) {
        void lavalinkManager?.init({
          id: client.user.id,
          username: client.user.username,
        });
      }
    });
  }

  return lavalinkManager;
}

export function getLavalinkManager(): LavalinkManager | null {
  return lavalinkManager;
}

export async function applyPlayerFilter(player: Player, filterName: FilterPresetName): Promise<void> {
  const preset = FilterPresets[filterName];
  if (!preset) return;

  if (filterName === "clear") {
    await player.filterManager.resetFilters();
    return;
  }

  if (preset.equalizer) {
    await player.filterManager.setEQ(preset.equalizer);
  }
  if (preset.timescale) {
    if (preset.timescale.speed) await player.filterManager.setSpeed(preset.timescale.speed);
    if (preset.timescale.pitch) await player.filterManager.setPitch(preset.timescale.pitch);
    if (preset.timescale.rate) await player.filterManager.setRate(preset.timescale.rate);
  }
  if (preset.rotation?.rotationHz) {
    await player.filterManager.toggleRotation();
  }
  if (preset.tremolo) {
    await player.filterManager.toggleTremolo();
  }
  if (preset.vibrato) {
    await player.filterManager.toggleVibrato();
  }
  if (preset.karaoke) {
    await player.filterManager.toggleKaraoke();
  }
}
