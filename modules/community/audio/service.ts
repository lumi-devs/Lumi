import type { ModuleServices } from "@lumi/module-kit";
import type { AudioConfig } from "./config.js";
import { DefaultAudioConfig } from "./config.js";
import { AudioManager } from "./lib/manager.js";
import type { AudioQueue } from "./lib/queue.js";
import { type GuildVoicePlayer, getGuildVoicePlayer } from "./player.js";

const moduleAudioManager = new AudioManager();

interface AudioDatabaseHelper {
  getConfig(guildId: string): Promise<Record<string, unknown> | null>;
  updateConfig(guildId: string, data: Partial<AudioConfig>): Promise<unknown>;
}

function getAudioHelper(services: ModuleServices): AudioDatabaseHelper | null {
  if (
    "helpers" in services &&
    services.db &&
    typeof services.db === "object" &&
    "audio" in services.db &&
    services.db.audio &&
    typeof services.db.audio === "object"
  ) {
    return services.db.audio as unknown as AudioDatabaseHelper;
  }
  return null;
}

export function getAudioManager(services?: ModuleServices): AudioManager {
  const fromCapability = services?.capabilities?.get<AudioManager>("audio");
  return fromCapability ?? moduleAudioManager;
}

export async function getGuildConfig(
  guildId: string,
  services: ModuleServices,
): Promise<AudioConfig> {
  const audioHelper = getAudioHelper(services);
  if (!audioHelper) return DefaultAudioConfig;

  const dbConfig = await audioHelper.getConfig(guildId);
  if (!dbConfig) return DefaultAudioConfig;

  return {
    defaultVolume:
      typeof dbConfig.defaultVolume === "number"
        ? dbConfig.defaultVolume
        : DefaultAudioConfig.defaultVolume,
    maxQueueLength:
      typeof dbConfig.maxQueueLength === "number"
        ? dbConfig.maxQueueLength
        : DefaultAudioConfig.maxQueueLength,
    djRoleId:
      typeof dbConfig.djRoleId === "string" ? dbConfig.djRoleId : undefined,
    autoDisconnectDelaySec:
      typeof dbConfig.autoDisconnectDelaySec === "number"
        ? dbConfig.autoDisconnectDelaySec
        : DefaultAudioConfig.autoDisconnectDelaySec,
    defaultLoopMode: (["off", "track", "queue"].includes(
      String(dbConfig.defaultLoopMode),
    )
      ? dbConfig.defaultLoopMode
      : "off") as "off" | "track" | "queue",
    autoplay:
      typeof dbConfig.autoplay === "boolean" ? dbConfig.autoplay : false,
    activeFilter:
      typeof dbConfig.activeFilter === "string"
        ? dbConfig.activeFilter
        : "none",
  };
}

export async function saveGuildConfig(
  guildId: string,
  services: ModuleServices,
  data: Partial<AudioConfig>,
): Promise<void> {
  const audioHelper = getAudioHelper(services);
  if (audioHelper) {
    await audioHelper.updateConfig(guildId, data);
  }
}

export function getGuildQueue(
  guildId: string,
  services?: ModuleServices,
): AudioQueue | undefined {
  return getAudioManager(services).getQueue(guildId);
}

export async function getOrCreateGuildQueue(
  guildId: string,
  services: ModuleServices,
): Promise<AudioQueue> {
  const config = await getGuildConfig(guildId, services);
  const vp = getVoicePlayer(guildId, services);
  vp.setAutoplay(config.autoplay);
  return getAudioManager(services).getOrCreateQueue(guildId, {
    maxQueueLength: config.maxQueueLength,
    defaultVolume: config.defaultVolume,
  });
}

export function getVoicePlayer(
  guildId: string,
  services?: ModuleServices,
): GuildVoicePlayer {
  const player = getGuildVoicePlayer(guildId, () =>
    getGuildQueue(guildId, services),
  );
  if (services) {
    player.setServicesGetter(() => services);
  }
  return player;
}
