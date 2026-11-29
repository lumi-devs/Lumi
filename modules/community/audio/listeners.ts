import { requireGuildId } from "@lumi/foundation";
import type { ListenerDefinition, ModuleServices } from "@lumi/module-kit";
import type { Interaction, VoiceState, GuildMember } from "discord.js";
import { AudioModuleName } from "./constants.js";
import { handleAudioInteraction } from "./interactions.js";
import { getGuildConfig, getGuildQueue, getVoicePlayer } from "./service.js";
import { destroyVoicePlayer, clearAllVoicePlayers } from "./player.js";
const disconnectTimers = new Map<string, NodeJS.Timeout>();

export function clearDisconnectTimer(guildId: string): void {
  const existing = disconnectTimers.get(guildId);
  if (existing) {
    clearTimeout(existing);
    disconnectTimers.delete(guildId);
  }
}

export function hasDisconnectTimer(guildId: string): boolean {
  return disconnectTimers.has(guildId);
}

export async function handleVoiceStateChange(
  oldState: VoiceState,
  newState: VoiceState,
  services: ModuleServices,
): Promise<void> {
  const guildId = requireGuildId(newState.guild.id ?? oldState.guild.id);
  if (!guildId) return;

  if (!services.modules.isEnabled(guildId, AudioModuleName)) return;

  const botId = services.client.user?.id;
  if (!botId) return;

  const queue = getGuildQueue(guildId, services);
  if (!queue) return;

  const botMember = newState.guild.members.me ?? oldState.guild.members.me;
  const botChannel = botMember?.voice.channel;
  if (!botChannel) {
    // Bot is not in any voice channel in this guild
    clearDisconnectTimer(guildId);
    if (queue.state !== "idle") {
      queue.stop();
      getVoicePlayer(guildId, services).stop();
    }
    return;
  }

  // Count human (non-bot) listeners in the channel
  const humanListeners = botChannel.members.filter((m) => !m.user.bot).size;

  if (humanListeners === 0) {
    if (!disconnectTimers.has(guildId)) {
      const config = await getGuildConfig(guildId, services);
      const delayMs = config.autoDisconnectDelaySec * 1000;

      const timer = setTimeout(() => {
        disconnectTimers.delete(guildId);
        const currentQueue = getGuildQueue(guildId, services);
        if (currentQueue) {
          currentQueue.stop();
          getVoicePlayer(guildId, services).stop();
        }
        services.observability.logger.info(
          `[audio] Auto-disconnected from empty voice channel in guild ${guildId}`,
        );
      }, delayMs);

      timer.unref();
      disconnectTimers.set(guildId, timer);
    }
  } else {
    // Humans are present; cancel any pending disconnect timer
    clearDisconnectTimer(guildId);
  }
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
    if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
    await handleAudioInteraction(interaction, services);
  },
};
/** Clean up voice player and timers when bot is kicked or leaves a guild */
export const guildMemberRemoveListener: ListenerDefinition = {
  event: "guildMemberRemove",
  async handler(member: GuildMember, services: ModuleServices) {
    const botId = services.client.user?.id;
    if (!botId || member.id !== botId) return;

    const guildId = member.guild.id;
    clearDisconnectTimer(guildId);
    destroyVoicePlayer(guildId);
    services.observability.logger.info(
      `[audio] Cleaned up voice player for guild ${guildId} (bot removed)`,
    );
  },
};

/** Clean up all voice players on bot shutdown */
export const clientDestroyListener: ListenerDefinition = {
  event: "clientDestroy",
  async handler(_client, services: ModuleServices) {
    clearAllVoicePlayers();
    disconnectTimers.clear();
    services.observability.logger.info("[audio] Cleaned up all voice players and timers (shutdown)");
  },
};
