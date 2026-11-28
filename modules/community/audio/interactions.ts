import type { AudioQueueStats } from "@lumi/audio";
import { requireGuildId } from "@lumi/foundation";
import type { ModuleServices } from "@lumi/module-kit";
import {
  ephemeralCard,
  makeEmptyCard,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
} from "@lumi/ui";
import type {
  ButtonInteraction,
  GuildMember,
  Interaction,
  StringSelectMenuInteraction,
} from "discord.js";
import { AudioCustomIds, AudioModuleName } from "./constants.js";
import { canControlAudio, validateVoiceAccess } from "./permissions.js";
import { fetchLyrics } from "./lyrics.js";
import { getGuildConfig, getGuildQueue, getVoicePlayer } from "./service.js";
import { createLyricsCard, createNowPlayingCard } from "./ui.js";

export async function handleAudioInteraction(
  interaction: Interaction,
  services: ModuleServices,
): Promise<boolean> {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return false;
  if (!interaction.customId.startsWith("audio:")) return false;

  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return false;

  if (!services.modules.isEnabled(guildId, AudioModuleName)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Module Disabled",
          "The Audio module is disabled in this server.",
        ),
      ),
    );
    return true;
  }

  const member = interaction.member as GuildMember | null;
  if (!member) return false;

  const botVoiceId = interaction.guild?.members.me?.voice.channelId;
  const voiceCheck = validateVoiceAccess(member, botVoiceId);
  if (!voiceCheck.allowed) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Voice Error",
          voiceCheck.reason ?? "Voice check failed.",
        ),
      ),
    );
    return true;
  }

  const config = await getGuildConfig(guildId, services);
  if (!canControlAudio(member, config)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Access Denied",
          "You do not have the DJ role required to control audio playback.",
        ),
      ),
    );
    return true;
  }

  const queue = getGuildQueue(guildId, services);
  if (!queue) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "No Audio",
          "There is no active music queue in this server.",
        ),
      ),
    );
    return true;
  }

  const voicePlayer = getVoicePlayer(guildId, services);

  switch (interaction.customId) {
    case AudioCustomIds.PlayPause: {
      if (queue.state === "playing") {
        queue.pause();
        voicePlayer.pause();
      } else if (queue.state === "paused") {
        queue.resume();
        voicePlayer.resume();
      }
      break;
    }
    case AudioCustomIds.Skip: {
      const next = queue.skip();
      if (next) {
        void voicePlayer.playTrack(next, queue);
      } else {
        voicePlayer.stop();
      }
      break;
    }
    case AudioCustomIds.Stop: {
      queue.stop();
      voicePlayer.stop();
      break;
    }
    case AudioCustomIds.Loop: {
      const nextLoop =
        queue.loopMode === "off"
          ? "track"
          : queue.loopMode === "track"
            ? "queue"
            : "off";
      queue.setLoopMode(nextLoop);
      break;
    }
    case AudioCustomIds.Shuffle: {
      queue.shuffle();
      break;
    }
    case AudioCustomIds.VolUp: {
      const newVol = queue.setVolume(queue.volume + 10);
      voicePlayer.setVolume(newVol);
      break;
    }
    case AudioCustomIds.VolDown: {
      const newVol = queue.setVolume(queue.volume - 10);
      voicePlayer.setVolume(newVol);
      break;
    }
    case AudioCustomIds.Save: {
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard(
            "Saved Track",
            `Saved **${queue.currentTrack?.title ?? "current song"}** to your saved tracks!`,
          ),
        ),
      );
      return true;
    }
    case AudioCustomIds.Lyrics: {
      await interaction.deferReply({ ephemeral: true });
      const track = queue.currentTrack;
      if (!track) {
        await interaction.editReply(
          ephemeralCard(
            makeEmptyCard(
              "No Track Playing",
              "There is no song currently playing to fetch lyrics for.",
            ),
          ),
        );
        return true;
      }
      const result = await fetchLyrics(track.title, track.author);
      if (result?.lyrics) {
        await interaction.editReply(
          createLyricsCard(result.title, result.artist, result.lyrics),
        );
      } else {
        await interaction.editReply(
          ephemeralCard(
            makeEmptyCard(
              "Lyrics Not Found",
              `Could not find lyrics for "${track.title}" by ${track.author}.`,
            ),
          ),
        );
      }
      return true;
    }
    case AudioCustomIds.PlayNow: {
      if (queue.tracks.length > 0) {
        const track = queue.skipto(queue.tracks.length);
        if (track) {
          void voicePlayer.playTrack(track, queue);
        }
      }
      break;
    }
    case AudioCustomIds.Remove: {
      if (queue.tracks.length > 0) {
        queue.remove(queue.tracks.length - 1);
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Removed Track", "Removed the track from the queue."),
          ),
        );
        return true;
      }
      break;
    }
    case AudioCustomIds.Similar: {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard(
            "Recommendation Mix",
            "Finding and queueing similar recommended tracks...",
          ),
        ),
      );
      return true;
    }
    default:
      return false;
  }

  await updatePlayerCard(interaction, queue.getStats());
  return true;
}

async function updatePlayerCard(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  stats: AudioQueueStats,
): Promise<void> {
  const card = createNowPlayingCard(stats);
  try {
    await interaction.update(card);
  } catch {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(card).catch(() => undefined);
    } else {
      await interaction.reply(card).catch(() => undefined);
    }
  }
}
