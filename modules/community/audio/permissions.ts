import type { ModuleServices } from "@lumi/module-kit";
import {
  hasPermitAccess,
  type PermitPermissionSet,
  permitEnforcementEnabled,
} from "@lumi/permits";
import type { GuildMember, VoiceBasedChannel } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import { AudioControlPermitNode } from "./constants.js";

export interface VoiceCheckResult {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly voiceChannel?: VoiceBasedChannel;
}

export interface AudioControlContext {
  readonly channelId?: string | null;
  readonly guildOwnerId?: string | null;
  readonly memberPermissions?: PermitPermissionSet | null;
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

/**
 * Single playback-control gate shared by slash commands and component
 * interactions: guild managers always pass, otherwise the `audio.control`
 * permit decides (permit enforcement off means everyone in voice may control).
 */
export async function canControlAudio(
  member: GuildMember,
  services: ModuleServices,
  guildId: string,
  context: AudioControlContext = {},
): Promise<boolean> {
  if (
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild)
  ) {
    return true;
  }

  if (!(await permitEnforcementEnabled(services.config, guildId))) {
    return true;
  }

  return hasPermitAccess(
    services,
    {
      guildId,
      userId: member.id,
      roleIds: [...member.roles.cache.keys()],
      channelId: context.channelId ?? null,
      guildOwnerId: context.guildOwnerId ?? null,
    },
    AudioControlPermitNode,
    {
      memberPermissions: context.memberPermissions ?? member.permissions,
    },
  );
}
