import { Shoukaku, Connectors, type Player, type Node } from "shoukaku";
import type { Client } from "discord.js";
import { FilterPresets, type FilterPresetName } from "@lumi/audio";

let shoukakuInstance: Shoukaku | null = null;
let isConnected = false;

export function isLavalinkAvailable(): boolean {
  if (!isConnected || !shoukakuInstance) return false;
  return [...shoukakuInstance.nodes.values()].some((n) => n.state === 1); // 1 = CONNECTED
}

export function initLavalink(client: Client): Shoukaku {
  if (shoukakuInstance) return shoukakuInstance;

  const host = process.env.LAVALINK_HOST ?? "127.0.0.1";
  const port = Number(process.env.LAVALINK_PORT ?? 2333);
  const password = process.env.LAVALINK_PASSWORD ?? "youshallnotpass";
  const secure = process.env.LAVALINK_SECURE === "true";

  const nodes = [
    {
      name: "primary-node",
      url: `${host}:${port}`,
      auth: password,
      secure,
    },
  ];

  shoukakuInstance = new Shoukaku(
    new Connectors.DiscordJS(client),
    nodes,
    {
      resume: true,
      resumeTimeout: 60,
      resumeByLibrary: true,
      reconnectTries: 10,
      reconnectInterval: 5,
      restTimeout: 10000,
      moveOnDisconnect: true,
      userAgent: "LumiMusicBot/2.0 (Shoukaku)",
    },
  );

  shoukakuInstance.on("ready", (name) => {
    isConnected = true;
    console.log(`[shoukaku] Node "${name}" connected at ${host}:${port}`);
  });

  shoukakuInstance.on("disconnect", (name, count) => {
    isConnected = false;
    console.warn(`[shoukaku] Node "${name}" disconnected. Reconnects left: ${count}`);
  });

  shoukakuInstance.on("error", (name, error) => {
    console.error(`[shoukaku] Node "${name}" error:`, error.message);
  });

  return shoukakuInstance;
}

export function getShoukaku(): Shoukaku | null {
  return shoukakuInstance;
}

export function getShoukakuNode(): Node | null {
  if (!shoukakuInstance) return null;
  const node = [...shoukakuInstance.nodes.values()].find((n) => n.state === 1);
  return node ?? null;
}

export function getShoukakuPlayer(guildId: string): Player | null {
  if (!shoukakuInstance) return null;
  return shoukakuInstance.players.get(guildId) ?? null;
}

export async function applyPlayerFilter(
  player: Player,
  filterName: FilterPresetName,
): Promise<void> {
  const preset = FilterPresets[filterName] ?? FilterPresets.clear;

  await player.setFilters({
    equalizer: preset.equalizer,
    timescale: preset.timescale ?? null,
    tremolo: preset.tremolo ?? null,
    vibrato: preset.vibrato ?? null,
    rotation: preset.rotation ?? null,
    karaoke: preset.karaoke ?? null,
  });
}
