import type { ModuleServices } from "@lumi/module-kit";
import type {
  ChatInputCommandInteraction,
  MessageComponentInteraction,
} from "discord.js";
import { AudioCustomIds } from "./constants.js";
import { type LyricsResult, renderSyncedLyricsWindow } from "./lyrics.js";
import { getGuildQueue, getVoicePlayer } from "./service.js";
import { createLyricsCard } from "./ui.js";

export async function deliverLyricsPanel(
  interaction: ChatInputCommandInteraction | MessageComponentInteraction,
  services: ModuleServices,
  guildId: string,
  res: LyricsResult,
  allowSynced: boolean,
): Promise<void> {
  const queue = allowSynced ? getGuildQueue(guildId, services) : null;
  const voicePlayer = allowSynced ? getVoicePlayer(guildId, services) : null;
  const synced = res.syncedLyrics;

  if (!allowSynced || !queue || !voicePlayer || !synced || synced.length === 0) {
    await interaction.editReply(
      createLyricsCard(res.title, res.artist, res.lyrics),
    );
    return;
  }

  const stopCustomId = `${AudioCustomIds.LyricsStopPrefix}${interaction.id}`;
  const trackTitle = queue.currentTrack?.title;
  const initialPos = voicePlayer.getPosition();
  const reply = await interaction.editReply(
    createLyricsCard(
      res.title,
      res.artist,
      renderSyncedLyricsWindow(synced, initialPos),
      { synced: true, stopCustomId },
    ),
  );

  let stopped = false;
  const stopSync = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };

  const timer = setInterval(async () => {
    if (stopped) return;
    const activeQueue = getGuildQueue(guildId, services);
    const activePlayer = getVoicePlayer(guildId, services);
    if (!activeQueue || activeQueue.currentTrack?.title !== trackTitle) {
      stopSync();
      await interaction
        .editReply(createLyricsCard(res.title, res.artist, res.lyrics))
        .catch(() => undefined);
      return;
    }
    const pos = activePlayer.getPosition();
    const windowText = renderSyncedLyricsWindow(synced, pos);
    await interaction
      .editReply(
        createLyricsCard(res.title, res.artist, windowText, {
          synced: true,
          stopCustomId,
        }),
      )
      .catch(() => stopSync());
  }, 2_000);
  timer.unref?.();

  const collector = reply.createMessageComponentCollector({
    filter: (i) =>
      i.customId === stopCustomId && i.user.id === interaction.user.id,
    time: 300_000,
    max: 1,
  });
  collector.on("collect", async (btn) => {
    stopSync();
    await btn
      .update(createLyricsCard(res.title, res.artist, res.lyrics))
      .catch(() => undefined);
  });
  collector.on("end", () => stopSync());
}
