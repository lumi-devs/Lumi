import type { AudioQueueStats, AudioTrack } from "@lumi/audio";
import { requireGuildId } from "@lumi/foundation";
import type { ModuleServices } from "@lumi/module-kit";
import {
  ephemeralCard,
  makeEmptyCard,
  makeErrorCard,
  makeSuccessCard,
  type CardReply,
} from "@lumi/ui";
import {
  MessageFlags,
  type ButtonInteraction,
  type GuildMember,
  type Interaction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { AudioCustomIds, AudioModuleName } from "./constants.js";
import { canControlAudio, validateVoiceAccess } from "./permissions.js";
import { fetchLyrics } from "./lyrics.js";
import { resolveTrackOnline } from "./search.js";
import { getMusicRecommendations } from "./recommendations.js";
import { getGuildConfig, getGuildQueue, getVoicePlayer, saveGuildConfig } from "./service.js";
import { createLyricsCard, createNowPlayingCard, createQueueCard } from "./ui.js";

export async function handleAudioInteraction(
  interaction: Interaction,
  services: ModuleServices,
): Promise<boolean> {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return false;
  if (!interaction.customId.startsWith("audio:")) return false;

  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return false;

  const replyEphemeral = async (card: CardReply) => {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(card).catch(() => undefined);
    } else {
      await interaction.reply({ ...card, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  };

  // 1. Validation checks before acknowledging interaction (prevents channel card corruption)
  if (!services.modules.isEnabled(guildId, AudioModuleName)) {
    await replyEphemeral(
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
    await replyEphemeral(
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
    await replyEphemeral(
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
    await replyEphemeral(
      ephemeralCard(
        makeErrorCard(
          "No Audio",
          "There is no active music queue in this server.",
        ),
      ),
    );
    return true;
  }

  const isEphemeralAction =
    interaction.customId === AudioCustomIds.Lyrics ||
    interaction.customId === AudioCustomIds.Similar ||
    interaction.customId === AudioCustomIds.Save ||
    interaction.customId === AudioCustomIds.Remove;

  // 2. Acknowledge ephemeral interaction within Discord's 3-second window
  if (isEphemeralAction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }

  const voicePlayer = getVoicePlayer(guildId, services);

  // 3. Handle Queue pagination buttons
  if (interaction.customId.startsWith("audio:queue_prev_") || interaction.customId.startsWith("audio:queue_next_")) {
    const pageNum = Number.parseInt(interaction.customId.split("_").pop() ?? "1", 10);
    const card = createQueueCard(queue.getStats(), pageNum);
    await interaction.update(card).catch(() => undefined);
    return true;
  }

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
        void voicePlayer.playTrack(next);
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
    case AudioCustomIds.Autoplay: {
      const newState = !voicePlayer.isAutoplayEnabled();
      voicePlayer.setAutoplay(newState);
      void saveGuildConfig(guildId, services, { autoplay: newState });
      if (newState && (!queue.currentTrack || queue.state !== "playing")) {
        const voiceChannel = member.voice.channel;
        if (voiceChannel) {
          await voicePlayer.connect(voiceChannel);
        }
        const next = queue.currentTrack ?? queue.next();
        if (next) {
          void voicePlayer.playTrack(next);
        } else {
          void voicePlayer.handleTrackEnd();
        }
      }
      break;
    }
    case AudioCustomIds.Save: {
      const current = queue.currentTrack;
      if (!current) {
        await replyEphemeral(
          ephemeralCard(
            makeEmptyCard("No Track Playing", "There is no song currently playing to save."),
          ),
        );
        return true;
      }
      const helper = (services as { helpers?: { audio?: { saveTrack: (userId: string, track: AudioTrack) => Promise<unknown> } } }).helpers?.audio;
      if (helper) {
        await helper.saveTrack(interaction.user.id, current).catch(() => undefined);
      }
      await replyEphemeral(
        ephemeralCard(
          makeSuccessCard(
            "Saved Track",
            `Saved **${current.title}** to your saved tracks!`,
          ),
        ),
      );
      return true;
    }
    case AudioCustomIds.Lyrics: {
      const track = queue.currentTrack;
      if (!track) {
        await replyEphemeral(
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
        await replyEphemeral(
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
          void voicePlayer.playTrack(track);
        }
      }
      break;
    }
    case AudioCustomIds.Remove: {
      if (queue.tracks.length > 0) {
        queue.remove(queue.tracks.length - 1);
        await replyEphemeral(
          ephemeralCard(
            makeSuccessCard("Removed Track", "Removed the track from the queue."),
          ),
        );
        return true;
      }
      await replyEphemeral(
        ephemeralCard(
          makeEmptyCard("Empty Queue", "No up-next tracks to remove."),
        ),
      );
      return true;
    }
    case AudioCustomIds.Similar: {
      const current = queue.currentTrack;
      if (!current) {
        await replyEphemeral(
          ephemeralCard(
            makeEmptyCard(
              "No Track Playing",
              "There is no song currently playing to find recommendations for.",
            ),
          ),
        );
        return true;
      }

      const selectedValue = interaction.isStringSelectMenu()
        ? interaction.values[0]
        : "rec";

      const isArtist = selectedValue?.startsWith("artist_");
      try {
        const queries = await getMusicRecommendations(
          current.title,
          current.author,
          isArtist ? "artist" : "mix",
        );

        const candidates: AudioTrack[] = [];
        for (const q of queries) {
          try {
            const resolved = await resolveTrackOnline(q, {
              id: interaction.user.id,
              tag: interaction.user.tag,
            });
            if (resolved) {
              candidates.push(resolved);
            }
          } catch {
            // Skip unresolvable track
          }
          if (candidates.length >= 5) break;
        }

        if (!candidates.length) {
          await replyEphemeral(
            ephemeralCard(
              makeEmptyCard(
                "No Recommendations Found",
                `Could not find similar tracks for "${current.title}".`,
              ),
            ),
          );
          return true;
        }

        for (const t of candidates) {
          queue.enqueue(t);
        }

        if (queue.state !== "playing" && queue.state !== "paused") {
          const next = queue.currentTrack ?? queue.next();
          if (next) void voicePlayer.playTrack(next);
        }

        await replyEphemeral(
          ephemeralCard(
            makeSuccessCard(
              "Recommendations Queued",
              `Queued **${candidates.length}** distinct songs based on **${current.title}**!`,
            ),
          ),
        );

        if (interaction.message) {
          const updatedCard = createNowPlayingCard(queue.getStats(), voicePlayer.isAutoplayEnabled());
          await interaction.message.edit(updatedCard).catch(() => undefined);
        }
        return true;
      } catch (err) {
        await replyEphemeral(
          ephemeralCard(
            makeErrorCard(
              "Recommendation Error",
              "Failed to fetch similar recommendations in time. Please try again.",
            ),
          ),
        );
        return true;
      }
    }
    default:
      return false;
  }

  await updatePlayerCard(interaction, queue.getStats(), voicePlayer.isAutoplayEnabled());
  return true;
}

async function updatePlayerCard(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  stats: AudioQueueStats,
  isAutoplay = false,
): Promise<void> {
  const card = createNowPlayingCard(stats, isAutoplay);
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(card).catch(() => undefined);
    } else {
      await interaction.update(card).catch(() => undefined);
    }
  } catch {
    // Ignore expired interaction
  }
}
