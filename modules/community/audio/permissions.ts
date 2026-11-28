import type { GuildMember, VoiceBasedChannel } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import type { AudioConfig } from "./config.js";

export interface VoiceCheckResult {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly voiceChannel?: VoiceBasedChannel;
}

export function validateVoiceAccess(
  member: GuildMember,
  botVoiceChannelId?: string | null,
): VoiceCheckResult {
  const memberVoiceChannel =
    member.voice?.channel ??
    member.guild?.voiceStates?.cache?.get(member.id)?.channel;
  if (!memberVoiceChannel) {
    return {
      allowed: false,
      reason: "You must be in a voice channel to use music commands.",
    };
  }

  if (botVoiceChannelId && memberVoiceChannel.id !== botVoiceChannelId) {
    return {
      allowed: false,
      reason: `You must be in the same voice channel (<#${botVoiceChannelId}>) as the bot.`,
      voiceChannel: memberVoiceChannel,
    };
  }

  return {
    allowed: true,
    voiceChannel: memberVoiceChannel,
  };
}

export function canControlAudio(
  member: GuildMember,
  config: AudioConfig,
): boolean {
  if (
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild)
  ) {
    return true;
  }

  if (config.djRoleId) {
    return member.roles.cache.has(config.djRoleId);
  }

  // Without a designated DJ role, any user in the voice channel can control playback
  return true;
}
