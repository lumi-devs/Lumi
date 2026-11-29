import { AudioManager, type AudioQueue } from "@lumi/audio";
import type { ModuleServices } from "@lumi/module-kit";
import type { AudioConfig } from "./config.js";
import { DefaultAudioConfig } from "./config.js";
import { getGuildVoicePlayer, type GuildVoicePlayer } from "./player.js";

const moduleAudioManager = new AudioManager();
const configCache = new Map<string, { config: AudioConfig; expiresAt: number }>();
const CONFIG_TTL_MS = 60_000;
interface AudioDatabaseHelper {
  getConfig(guildId: string): Promise<Record<string, unknown> | null>;
  updateConfig(guildId: string, data: Partial<AudioConfig>): Promise<unknown>;
}

function getAudioHelper(services: ModuleServices): AudioDatabaseHelper | null {
  if (
    "helpers" in services &&
    services.helpers &&
    typeof services.helpers === "object" &&
    "audio" in services.helpers &&
    services.helpers.audio &&
    typeof services.helpers.audio === "object"
  ) {
    return services.helpers.audio as unknown as AudioDatabaseHelper;
  }
  return null;
}


export function invalidateGuildConfigCache(guildId: string): void {
  configCache.delete(guildId);
}


export function getAudioManager(services?: ModuleServices): AudioManager {
  const custom = (services as { audio?: AudioManager } | undefined)?.audio;
  return custom ?? moduleAudioManager;
}

export async function getGuildConfig(
  guildId: string,
  services: ModuleServices,
): Promise<AudioConfig> {
  const now = Date.now();
  const cached = configCache.get(guildId);
  if (cached && cached.expiresAt > now) {
    return cached.config;
  }

  const audioHelper = getAudioHelper(services);
  if (audioHelper) {
    const dbConfig = await audioHelper.getConfig(guildId);
    if (dbConfig) {
      const resolved: AudioConfig = {
        defaultVolume: typeof dbConfig.defaultVolume === "number" ? dbConfig.defaultVolume : DefaultAudioConfig.defaultVolume,
        maxQueueLength: typeof dbConfig.maxQueueLength === "number" ? dbConfig.maxQueueLength : DefaultAudioConfig.maxQueueLength,
        djRoleId: typeof dbConfig.djRoleId === "string" ? dbConfig.djRoleId : undefined,
        autoDisconnectDelaySec: typeof dbConfig.autoDisconnectDelaySec === "number" ? dbConfig.autoDisconnectDelaySec : DefaultAudioConfig.autoDisconnectDelaySec,
        defaultLoopMode: (["off", "track", "queue"].includes(String(dbConfig.defaultLoopMode)) ? dbConfig.defaultLoopMode : "off") as "off" | "track" | "queue",
        autoplay: typeof dbConfig.autoplay === "boolean" ? dbConfig.autoplay : false,
        activeFilter: typeof dbConfig.activeFilter === "string" ? dbConfig.activeFilter : "none",
      };
      configCache.set(guildId, { config: resolved, expiresAt: now + CONFIG_TTL_MS });
      return resolved;
    }
  }

  configCache.set(guildId, { config: DefaultAudioConfig, expiresAt: now + CONFIG_TTL_MS });
  return DefaultAudioConfig;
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
  const current = await getGuildConfig(guildId, services);
  const updated = { ...current, ...data };
  configCache.set(guildId, { config: updated, expiresAt: Date.now() + CONFIG_TTL_MS });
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
  const player = getGuildVoicePlayer(guildId, () => getGuildQueue(guildId, services));
  if (services) {
    player.setServicesGetter(() => services);
  }
  return player;
}
