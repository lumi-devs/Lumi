import type { ModuleServices } from "@lumi/module-kit";
import { ChannelType, type VoiceState } from "discord.js";
import { getTempVcConfigWithGenerators, isModuleEnabled } from "./config.js";
import {
  cancelChannelExpiration,
  createTempVoiceChannel,
  deleteTempVoiceChannel,
  findTempChannel,
  scheduleChannelExpiration,
  updateTempRecord,
} from "./panel.js";

/**
 * Handles Discord voiceStateUpdate events for tempvc channel creation,
 * empty-channel expiration scheduling, and owner-leave deletion.
 */
export async function handleVoiceStateChange(
  oldState: VoiceState,
  newState: VoiceState,
  services: ModuleServices,
): Promise<void> {
  if (oldState.channelId === newState.channelId) return;

  const guildId = newState.guild?.id ?? oldState.guild?.id;
  if (!guildId || !isModuleEnabled(services, guildId)) return;

  const { config, generatorsByChannelId } = await getTempVcConfigWithGenerators(
    services,
    guildId,
  );

  const generator = newState.channelId
    ? generatorsByChannelId.get(newState.channelId)
    : undefined;

  const [leftRecord, joinedRecord] = await Promise.all([
    oldState.channelId
      ? findTempChannel(services, oldState.channelId)
      : Promise.resolve(null),
    newState.channelId && !generator
      ? findTempChannel(services, newState.channelId)
      : Promise.resolve(null),
  ]);

  if (oldState.channelId && leftRecord && leftRecord.guildId === guildId) {
    if (oldState.member?.id === leftRecord.ownerId && config.ownerLeaveDelete) {
      const deleted = await deleteTempVoiceChannel(
        services,
        guildId,
        oldState.channelId,
      );
      if (!deleted) {
        const expiresAtMs = Date.now() + config.emptyTimeoutMs;
        await updateTempRecord(services, oldState.channelId, {
          expiresAt: new Date(expiresAtMs),
        });
        scheduleChannelExpiration(
          services,
          guildId,
          oldState.channelId,
          expiresAtMs,
        );
      }
    } else {
      const channel = oldState.guild?.channels.cache.get(oldState.channelId);
      if (
        channel &&
        channel.type === ChannelType.GuildVoice &&
        channel.members.size === 0
      ) {
        const expiresAtMs = Date.now() + config.emptyTimeoutMs;
        await updateTempRecord(services, oldState.channelId, {
          expiresAt: new Date(expiresAtMs),
        });
        scheduleChannelExpiration(
          services,
          guildId,
          oldState.channelId,
          expiresAtMs,
        );
      }
    }
  }

  if (!newState.channelId) return;

  if (generator && newState.member) {
    await createTempVoiceChannel(
      services,
      guildId,
      newState.member,
      config,
      generator,
    );
    return;
  }

  if (joinedRecord && joinedRecord.guildId === guildId) {
    cancelChannelExpiration(newState.channelId);
    if (
      joinedRecord.expiresAt !== null &&
      joinedRecord.expiresAt !== undefined
    ) {
      await updateTempRecord(services, newState.channelId, { expiresAt: null });
    }
  }
}
