import { AudioCustomIds } from "./constants.js";

export const RECOMMENDED_STANDARD_BITRATE = 96_000;
export const RECOMMENDED_BOOSTED_BITRATE = 128_000;

export interface BitrateSuggestion {
  currentKbps: number;
  targetBitrate: number;
  targetKbps: number;
}

export function getSuggestedBitrate(
  currentBitrate: number,
  guildMaxBitrate: number,
): BitrateSuggestion | null {
  const targetBitrate =
    guildMaxBitrate >= RECOMMENDED_BOOSTED_BITRATE
      ? RECOMMENDED_BOOSTED_BITRATE
      : RECOMMENDED_STANDARD_BITRATE;

  if (currentBitrate >= targetBitrate) return null;

  return {
    currentKbps: Math.round(currentBitrate / 1000),
    targetBitrate,
    targetKbps: Math.round(targetBitrate / 1000),
  };
}

export function parseBitrateBoostCustomId(
  customId: string,
): { channelId: string; targetBitrate: number } | null {
  if (!customId.startsWith(AudioCustomIds.BitrateBoostPrefix)) return null;
  const rest = customId.slice(AudioCustomIds.BitrateBoostPrefix.length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || rest.indexOf(":", sep + 1) !== -1) return null;

  const channelId = rest.slice(0, sep);
  const rawBitrate = rest.slice(sep + 1);
  if (!/^\d+$/.test(channelId) || !/^\d+$/.test(rawBitrate)) return null;

  const targetBitrate = Number.parseInt(rawBitrate, 10);
  if (!Number.isFinite(targetBitrate) || targetBitrate < 8_000) return null;

  return { channelId, targetBitrate };
}
