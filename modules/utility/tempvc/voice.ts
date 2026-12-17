import type { ModuleServices } from "@lumi/module-kit";
import type { VoiceState } from "discord.js";
import { getTempVcConfigWithGenerators, isModuleEnabled } from "./config.js";
import {
  cancelChannelExpiration,
  createTempVoiceChannel,
  deleteTempVoiceChannel,
  findTempChannel,
  refreshChannelPanel,
  resolveGuildVoiceChannel,
  scheduleChannelExpiration,
  type TempVcConfig,
  updateTempRecord,
} from "./panel.js";

async function handleTempChannelLeave(
  services: ModuleServices,
  guildId: string,
  channelId: string,
  config: TempVcConfig,
): Promise<void> {
  const channel = await resolveGuildVoiceChannel(services, guildId, channelId);
  if (!channel) {
    cancelChannelExpiration(channelId);
    await services.db.utility.tempvc.delete(channelId);
    return;
  }
  if (channel.members.size > 0) {
    await refreshChannelPanel(services, guildId, channelId);
    return;
  }

  if (config.emptyTimeoutMs <= 0) {
    await deleteTempVoiceChannel(services, guildId, channelId);
    return;
  }

  const expiresAtMs = Date.now() + config.emptyTimeoutMs;
  const updated = await updateTempRecord(services, channelId, {
    expiresAt: new Date(expiresAtMs),
  });
  if (!updated) {
    if (!(await findTempChannel(services, channelId))) {
      cancelChannelExpiration(channelId);
      return;
    }
    services.observability?.logger?.warn?.(
      "tempvc expiry write failed; reconcile will retry",
      { guildId, channelId },
    );
  } else {
    scheduleChannelExpiration(services, guildId, channelId, expiresAtMs);
  }
  await refreshChannelPanel(services, guildId, channelId);
}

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
    await handleTempChannelLeave(
      services,
      guildId,
      oldState.channelId,
      config,
    );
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
    await refreshChannelPanel(services, guildId, newState.channelId);
  }
}
