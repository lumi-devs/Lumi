import type { ListenerDefinition, ModuleServices } from "@lumi/module-kit";
import { requireGuildId } from "@lumi/module-kit";
import type { Interaction, VoiceState } from "discord.js";
import { AudioModuleName } from "./constants.js";
import { handleAudioInteraction } from "./interactions.js";
import { getGuildConfig, getGuildQueue, getVoicePlayer } from "./service.js";

const disconnectTimers = new Map<string, NodeJS.Timeout>();

export function clearDisconnectTimer(guildId: string): void {
  const existing = disconnectTimers.get(guildId);
  if (existing) {
    clearTimeout(existing);
    disconnectTimers.delete(guildId);
  }
}

function hasHumanListeners(
  guild: VoiceState["guild"],
  channelId: string,
): boolean {
  for (const vs of guild.voiceStates.cache.values()) {
    if (vs.channelId === channelId && !vs.member?.user.bot) {
      return true;
    }
  }
  return false;
}

export async function handleVoiceStateChange(
  oldState: VoiceState,
  newState: VoiceState,
  services: ModuleServices,
): Promise<void> {
  const guild = newState.guild ?? oldState.guild;
  const guildId = requireGuildId(guild.id);
  if (!guildId) return;

  if (!services.modules.isEnabled(guildId, AudioModuleName)) return;

  const botId = services.client.user?.id;
  if (!botId) return;

  const queue = getGuildQueue(guildId, services);
  if (!queue) return;

  const voicePlayer = getVoicePlayer(guildId, services);
  const botChannel = guild.members.me?.voice.channel;
  if (!botChannel) {
    clearDisconnectTimer(guildId);
    if (queue.state !== "idle") {
      await voicePlayer.stop();
    }
    if (voicePlayer.isConnected()) {
      voicePlayer.destroy();
    }
    return;
  }

  if (hasHumanListeners(guild, botChannel.id)) {
    clearDisconnectTimer(guildId);
    await voicePlayer.resumeIfAutoPaused();
    return;
  }

  await voicePlayer.pauseForEmptyChannel();

  if (disconnectTimers.has(guildId)) return;

  const config = await getGuildConfig(guildId, services);
  if (disconnectTimers.has(guildId)) return;

  const currentBotChannel = guild.members.me?.voice.channel;
  if (!currentBotChannel || hasHumanListeners(guild, currentBotChannel.id)) {
    return;
  }

  const delayMs = config.autoDisconnectDelaySec * 1000;
  voicePlayer.setAutoDisconnectDelay(delayMs);
  const timer = setTimeout(() => {
    disconnectTimers.delete(guildId);
    const activeChannel = guild.members.me?.voice.channel;
    if (activeChannel && hasHumanListeners(guild, activeChannel.id)) {
      void voicePlayer.resumeIfAutoPaused().catch((error: unknown) => {
        services.observability.logger.warn(
          "[audio] failed to resume after listeners returned",
          {
            guildId,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      });
      return;
    }
    getGuildQueue(guildId, services)?.stop();
    voicePlayer.destroy();
    services.observability.logger.info(
      `[audio] Auto-disconnected from empty voice channel in guild ${guildId}`,
    );
  }, delayMs);

  timer.unref();
  disconnectTimers.set(guildId, timer);
}

export const voiceStateListener: ListenerDefinition = {
  event: "voiceStateUpdate",
  async handler(
    oldState: VoiceState,
    newState: VoiceState,
    services: ModuleServices,
  ) {
    await handleVoiceStateChange(oldState, newState, services);
  },
};

export const audioInteractionListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: Interaction, services: ModuleServices) {
    if (
      !interaction.isButton() &&
      !interaction.isStringSelectMenu() &&
      !interaction.isModalSubmit()
    ) {
      return;
    }
    await handleAudioInteraction(interaction, services);
  },
};
