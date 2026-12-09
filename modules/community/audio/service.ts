import type { ModuleServices } from "@lumi/module-kit";
import {
  type AudioConfig,
  AudioConfigSchema,
  DefaultAudioConfig,
} from "./config.js";
import { AudioModuleName } from "./constants.js";
import { AudioManager } from "./lib/manager.js";
import type { AudioQueue } from "./lib/queue.js";
import { type GuildVoicePlayer, getGuildVoicePlayer } from "./player.js";

const moduleAudioManager = new AudioManager();

export function getAudioManager(services?: ModuleServices): AudioManager {
  const fromCapability = services?.capabilities?.get<AudioManager>("audio");
  return fromCapability ?? moduleAudioManager;
}

export async function getGuildConfig(
  guildId: string,
  services: ModuleServices,
): Promise<AudioConfig> {
  let stored: unknown;
  try {
    stored = await services.moduleConfig.read(guildId, AudioModuleName);
  } catch (error) {
    services.observability.logger.warn("[audio] config read failed", {
      guildId,
      error,
    });
    return DefaultAudioConfig;
  }
  const parsed = AudioConfigSchema.safeParse(stored ?? {});
  if (parsed.success) return parsed.data;
  services.observability.logger.warn("[audio] invalid config, using defaults", {
    guildId,
    issues: parsed.error.issues,
  });
  return DefaultAudioConfig;
}

export async function saveGuildConfig(
  guildId: string,
  services: ModuleServices,
  data: Partial<AudioConfig>,
): Promise<void> {
  const current = await getGuildConfig(guildId, services);
  await services.moduleConfig.save(guildId, AudioModuleName, {
    ...current,
    ...data,
  });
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
  vp.setAutoDisconnectDelay(config.autoDisconnectDelaySec * 1000);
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
