import { AudioManager, type AudioQueue } from "@lumi/audio";
import type { ModuleServices } from "@lumi/module-kit";
import type { AudioConfig } from "./config.js";
import { DefaultAudioConfig } from "./config.js";
import { AudioModuleName } from "./constants.js";
import { getGuildVoicePlayer, type GuildVoicePlayer } from "./player.js";

const moduleAudioManager = new AudioManager();

export function getAudioManager(services?: ModuleServices): AudioManager {
  const custom = (services as { audio?: AudioManager } | undefined)?.audio;
  return custom ?? moduleAudioManager;
}

export async function getGuildConfig(
  guildId: string,
  services: ModuleServices,
): Promise<AudioConfig> {
  const raw = await services.moduleConfig.read(guildId, AudioModuleName);
  if (!raw || typeof raw !== "object") {
    return DefaultAudioConfig;
  }
  const rec = raw as Record<string, unknown>;
  return {
    defaultVolume:
      typeof rec.defaultVolume === "number"
        ? rec.defaultVolume
        : DefaultAudioConfig.defaultVolume,
    maxQueueLength:
      typeof rec.maxQueueLength === "number"
        ? rec.maxQueueLength
        : DefaultAudioConfig.maxQueueLength,
    djRoleId: typeof rec.djRoleId === "string" ? rec.djRoleId : undefined,
    autoDisconnectDelaySec:
      typeof rec.autoDisconnectDelaySec === "number"
        ? rec.autoDisconnectDelaySec
        : DefaultAudioConfig.autoDisconnectDelaySec,
  };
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
  return getAudioManager(services).getOrCreateQueue(guildId, {
    maxQueueLength: config.maxQueueLength,
    defaultVolume: config.defaultVolume,
  });
}

export function getVoicePlayer(
  guildId: string,
  services?: ModuleServices,
): GuildVoicePlayer {
  return getGuildVoicePlayer(guildId, () => getGuildQueue(guildId, services));
}
