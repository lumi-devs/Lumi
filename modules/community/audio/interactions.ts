import type { ModuleServices } from "@lumi/module-kit";
import { isSnowflake, requireGuildId } from "@lumi/module-kit";
import {
  type CardReply,
  ephemeralCard,
  makeEmptyCard,
  makeErrorCard,
  makeSuccessCard,
} from "@lumi/ui";
import {
  type ButtonInteraction,
  type GuildMember,
  type Interaction,
  MessageFlags,
  PermissionFlagsBits,
  type StringSelectMenuInteraction,
} from "discord.js";
import { botMember } from "../../shared/roles.js";
import { parseBitrateBoostCustomId } from "./bitrate.js";
import { AudioCustomIds, AudioModuleName } from "./constants.js";
import { type FilterPresetName, FilterPresets } from "./lib/filters.js";
import type { AudioQueue } from "./lib/queue.js";
import { fetchLyrics } from "./lyrics.js";
import { deliverLyricsPanel } from "./lyricsPanel.js";
import { canControlAudio, validateVoiceAccess } from "./permissions.js";
import type { GuildVoicePlayer } from "./player.js";
import { getRecommendedTracks } from "./search.js";
import { getGuildQueue, getVoicePlayer, saveGuildConfig } from "./service.js";
import {
  createFilterSelectCard,
  createNowPlayingCard,
  createQueueCard,
} from "./ui.js";

type AudioComponentInteraction =
  ButtonInteraction | StringSelectMenuInteraction;

const MORE_ACTION_MAP: Record<string, string> = {
  loop: AudioCustomIds.Loop,
  shuffle: AudioCustomIds.Shuffle,
  autoplay: AudioCustomIds.Autoplay,
  save: AudioCustomIds.Save,
  filters: AudioCustomIds.AudioFilters,
  artist: AudioCustomIds.Similar,
  rec: AudioCustomIds.Similar,
};

const NEXT_LOOP_MODE = {
  off: "track",
  track: "queue",
  queue: "off",
} as const;

async function replyEphemeral(
  interaction: AudioComponentInteraction,
  card: CardReply,
): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(card).catch(() => undefined);
    return;
  }
  await interaction.reply(ephemeralCard(card)).catch(() => undefined);
}

function replyError(
  interaction: AudioComponentInteraction,
  title: string,
  description: string,
): Promise<void> {
  return replyEphemeral(interaction, makeErrorCard(title, description));
}

function replyEmpty(
  interaction: AudioComponentInteraction,
  title: string,
  description: string,
): Promise<void> {
  return replyEphemeral(interaction, makeEmptyCard(title, description));
}

function replySuccess(
  interaction: AudioComponentInteraction,
  title: string,
  description: string,
): Promise<void> {
  return replyEphemeral(interaction, makeSuccessCard(title, description));
}

function isLyricsInteraction(interaction: AudioComponentInteraction): boolean {
  return (
    interaction.customId === AudioCustomIds.More &&
    interaction.isStringSelectMenu() &&
    interaction.values[0] === "lyrics"
  );
}

function extractTrackFromCard(
  interaction: AudioComponentInteraction,
): { title: string; author: string } | null {
  const cardText = JSON.stringify(interaction.message?.components ?? []);
  const titleMatch = cardText.match(/(?:### |\*\*)\[([^\]]+)\]\([^)]+\)/);
  if (!titleMatch?.[1]) return null;
  const authorMatch = cardText.match(/by `([^`]+)`/);
  return { title: titleMatch[1], author: authorMatch?.[1] ?? "" };
}

async function handleLyricsAction(
  interaction: AudioComponentInteraction,
  guildId: string,
  services: ModuleServices,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const track =
    getGuildQueue(guildId, services)?.currentTrack ??
    getVoicePlayer(guildId, services).getLastTrack() ??
    extractTrackFromCard(interaction);

  if (!track) {
    await replyEmpty(
      interaction,
      "No track",
      "No track found for this player card.",
    );
    return;
  }

  const result = await fetchLyrics(track.title, track.author);
  if (result?.lyrics) {
    await deliverLyricsPanel(
      interaction,
      services,
      interaction.guildId!,
      result,
      true,
    );
    return;
  }

  await replyEmpty(
    interaction,
    "Lyrics not found",
    `Could not find lyrics for "${track.title}" by ${track.author}.`,
  );
}

async function handleSimilarAction(
  interaction: AudioComponentInteraction,
  queue: AudioQueue,
  voicePlayer: GuildVoicePlayer,
): Promise<void> {
  const current = queue.currentTrack;
  if (!current) {
    await replyEmpty(
      interaction,
      "No track playing",
      "There is no song currently playing to find recommendations for.",
    );
    return;
  }

  const selected = interaction.isStringSelectMenu()
    ? interaction.values[0]
    : "rec";
  const mode = selected === "artist" ? "artist" : "mix";

  try {
    const candidates = await getRecommendedTracks(
      current.title,
      current.author,
      mode,
      { id: interaction.user.id, tag: interaction.user.tag },
      [
        ...queue.tracks.map((track) => track.title),
        ...(voicePlayer.getLastTrack()
          ? [voicePlayer.getLastTrack()!.title]
          : []),
      ],
    );

    if (candidates.length === 0) {
      await replyEmpty(
        interaction,
        "No similar tracks",
        "Couldn't find matching tracks for this song.",
      );
      return;
    }

    let added = 0;
    for (const track of candidates) {
      if (queue.enqueue(track)) added++;
    }
    const label = mode === "artist" ? current.author : "Related mix";
    await replySuccess(
      interaction,
      "Recommendations queued",
      `Added **${added}** track(s) matching **${label}** to the queue.`,
    );

    if (interaction.message?.editable) {
      const updated = createNowPlayingCard(
        queue.getStats(),
        voicePlayer.isAutoplayEnabled(),
      );
      await interaction.message.edit(updated).catch(() => undefined);
    }
  } catch {
    await replyError(
      interaction,
      "Recommendation error",
      "Failed to fetch similar recommendations. Please try again.",
    );
  }
}

async function updateNowPlayingCard(
  interaction: AudioComponentInteraction,
  queue: AudioQueue,
  voicePlayer: GuildVoicePlayer,
): Promise<void> {
  const card = createNowPlayingCard(
    queue.getStats(),
    voicePlayer.isAutoplayEnabled(),
  );
  if (interaction.isButton()) {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(card).catch(() => undefined);
    } else {
      await interaction.update(card).catch(() => undefined);
    }
    voicePlayer.setNowPlayingMessage(interaction.message);
    return;
  }
  if (interaction.message?.editable) {
    await interaction.message.edit(card).catch(() => undefined);
    voicePlayer.setNowPlayingMessage(interaction.message);
    await replySuccess(interaction, "Updated", "Player updated.");
    return;
  }
  await replyEphemeral(interaction, card);
}

async function handleBitrateAction(
  interaction: ButtonInteraction,
  member: GuildMember,
): Promise<void> {
  if (interaction.customId === AudioCustomIds.BitrateDismiss) {
    await interaction.deferUpdate();
    await interaction.message?.delete().catch(() => undefined);
    return;
  }

  const parsed = parseBitrateBoostCustomId(interaction.customId);
  const guild = interaction.guild;
  if (!parsed || !guild) {
    await replyError(
      interaction,
      "Invalid action",
      "Could not parse the voice channel bitrate request.",
    );
    return;
  }

  const channel = guild.channels.cache.get(parsed.channelId);
  if (!channel?.isVoiceBased()) {
    await replyError(
      interaction,
      "Channel not found",
      "That voice channel no longer exists.",
    );
    return;
  }

  if (!member.permissionsIn(channel).has(PermissionFlagsBits.ManageChannels)) {
    await replyError(
      interaction,
      "Permission required",
      "You need **Manage Channels** permission in that voice channel to change its bitrate.",
    );
    return;
  }

  const me = await botMember(guild);
  if (!me?.permissionsIn(channel).has(PermissionFlagsBits.ManageChannels)) {
    await replyError(
      interaction,
      "Missing bot permission",
      "I need **Manage Channels** permission in that voice channel to update its bitrate.",
    );
    return;
  }

  const clampedBitrate = Math.min(parsed.targetBitrate, guild.maximumBitrate);
  try {
    await channel.setBitrate(
      clampedBitrate,
      `Bitrate boosted by ${member.user.tag} via Lumi music`,
    );
    const card = makeSuccessCard(
      "Voice Bitrate Updated",
      `Increased <#${channel.id}> bitrate to **${Math.round(clampedBitrate / 1000)} kbps**.`,
    );
    await interaction.update(card);
  } catch {
    await replyError(
      interaction,
      "Bitrate update failed",
      "Could not update the voice channel bitrate.",
    );
  }
}

export async function handleAudioInteraction(
  interaction: Interaction,
  services: ModuleServices,
): Promise<boolean> {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) {
    return false;
  }
  if (!interaction.customId.startsWith("audio:")) return false;

  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return false;

  if (!services.modules.isEnabled(guildId, AudioModuleName)) {
    await replyError(
      interaction,
      "Module disabled",
      "The Audio module is disabled in this server.",
    );
    return true;
  }

  const member = interaction.member as GuildMember | null;
  if (!member) return false;

  if (isLyricsInteraction(interaction)) {
    await handleLyricsAction(interaction, guildId, services);
    return true;
  }

  if (
    interaction.isButton() &&
    (interaction.customId === AudioCustomIds.BitrateDismiss ||
      interaction.customId.startsWith(AudioCustomIds.BitrateBoostPrefix))
  ) {
    await handleBitrateAction(interaction, member);
    return true;
  }

  const botVoiceId = interaction.guild?.members.me?.voice.channelId;
  const voiceCheck = validateVoiceAccess(member, botVoiceId);
  if (!voiceCheck.allowed) {
    await replyError(
      interaction,
      "Voice error",
      voiceCheck.reason ?? "Voice check failed.",
    );
    return true;
  }

  const allowed = await canControlAudio(member, services, guildId, {
    channelId: interaction.channelId,
    guildOwnerId: interaction.guild?.ownerId ?? null,
    memberPermissions: interaction.memberPermissions ?? null,
  });
  if (!allowed) {
    await replyError(
      interaction,
      "Access denied",
      "You need the `audio.control` permit to control audio playback.",
    );
    return true;
  }
  const queue = getGuildQueue(guildId, services);
  if (!queue) {
    await replyError(
      interaction,
      "No audio",
      "There is no active music queue in this server.",
    );
    return true;
  }

  const voicePlayer = getVoicePlayer(guildId, services);

  if (
    interaction.isButton() &&
    (interaction.customId.startsWith(AudioCustomIds.QueuePrevPrefix) ||
      interaction.customId.startsWith(AudioCustomIds.QueueNextPrefix))
  ) {
    const suffix = interaction.customId.startsWith(
      AudioCustomIds.QueuePrevPrefix,
    )
      ? interaction.customId.slice(AudioCustomIds.QueuePrevPrefix.length)
      : interaction.customId.slice(AudioCustomIds.QueueNextPrefix.length);
    const [pagePart, ownerId] = suffix.split(":");
    if (ownerId && isSnowflake(ownerId) && interaction.user.id !== ownerId) {
      await replyError(
        interaction,
        "Not your panel",
        "This queue view belongs to another member. Run `/queue view` to open your own.",
      );
      return true;
    }
    const pageNum = Number.parseInt(pagePart ?? "1", 10);
    await interaction
      .update(createQueueCard(queue.getStats(), pageNum, ownerId ?? interaction.user.id))
      .catch(() => undefined);
    return true;
  }

  const actionId =
    interaction.customId === AudioCustomIds.More &&
    interaction.isStringSelectMenu()
      ? (MORE_ACTION_MAP[interaction.values[0] ?? ""] ?? interaction.customId)
      : interaction.customId;

  const cardUpdatingActions = new Set<string>([
    AudioCustomIds.PlayPause,
    AudioCustomIds.Skip,
    AudioCustomIds.Previous,
    AudioCustomIds.Stop,
    AudioCustomIds.VolumeDown,
    AudioCustomIds.VolumeUp,
    AudioCustomIds.SeekBack,
    AudioCustomIds.SeekForward,
    AudioCustomIds.Loop,
    AudioCustomIds.Shuffle,
    AudioCustomIds.Autoplay,
    AudioCustomIds.PlayNow,
  ]);
  if (interaction.isButton() && cardUpdatingActions.has(actionId)) {
    await interaction.deferUpdate().catch(() => undefined);
  }

  switch (actionId) {
    case AudioCustomIds.PlayPause:
      if (queue.state === "playing") {
        await voicePlayer.pause();
      } else if (queue.state === "paused") {
        await voicePlayer.resume();
      }
      break;
    case AudioCustomIds.Skip:
      await voicePlayer.skip();
      break;
    case AudioCustomIds.Previous: {
      const previous = await voicePlayer.previous();
      if (!previous) {
        if (interaction.deferred) {
          await interaction
            .followUp(
              ephemeralCard(
                makeEmptyCard(
                  "No previous track",
                  "Nothing has played before this track in this session.",
                ),
              ),
            )
            .catch(() => undefined);
        } else {
          await replyEmpty(
            interaction,
            "No previous track",
            "Nothing has played before this track in this session.",
          );
        }
        return true;
      }
      break;
    }
    case AudioCustomIds.Stop:
      await voicePlayer.leave();
      break;
    case AudioCustomIds.VolumeDown:
      await voicePlayer.setVolume(queue.volume - 10);
      break;
    case AudioCustomIds.VolumeUp:
      await voicePlayer.setVolume(queue.volume + 10);
      break;
    case AudioCustomIds.SeekBack:
    case AudioCustomIds.SeekForward: {
      const current = queue.currentTrack;
      if (!current || current.durationMs <= 0) {
        if (interaction.deferred) {
          await interaction
            .followUp(
              ephemeralCard(
                makeEmptyCard(
                  "Cannot seek",
                  "There is no seekable track playing.",
                ),
              ),
            )
            .catch(() => undefined);
        } else {
          await replyEmpty(
            interaction,
            "Cannot seek",
            "There is no seekable track playing.",
          );
        }
        return true;
      }
      const delta = actionId === AudioCustomIds.SeekBack ? -10_000 : 10_000;
      const target = Math.min(
        current.durationMs,
        Math.max(0, voicePlayer.getPosition() + delta),
      );
      await voicePlayer.seek(target);
      break;
    }
    case AudioCustomIds.Loop:
      queue.setLoopMode(NEXT_LOOP_MODE[queue.loopMode]);
      break;
    case AudioCustomIds.Shuffle:
      queue.shuffle();
      break;
    case AudioCustomIds.AudioFilters:
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await replyEphemeral(interaction, createFilterSelectCard());
      return true;
    case AudioCustomIds.FilterSelect: {
      if (!interaction.isStringSelectMenu()) return false;
      const preset = interaction.values[0] as FilterPresetName | undefined;
      if (!preset || !(preset in FilterPresets)) {
        await replyError(
          interaction,
          "Invalid profile",
          "Unknown audio profile.",
        );
        return true;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        await voicePlayer.setFilter(preset);
        await replySuccess(
          interaction,
          preset === "clear"
            ? "Audio profile cleared"
            : "Audio Profile Applied",
          preset === "clear"
            ? "Cleared all active DSP audio filters."
            : `Applied the **${preset}** DSP profile.`,
        );
      } catch (err) {
        await replyError(
          interaction,
          "Profile error",
          `Failed to apply **${preset}**: ${(err as Error).message}`,
        );
      }
      return true;
    }
    case AudioCustomIds.Autoplay: {
      const newState = !voicePlayer.isAutoplayEnabled();
      voicePlayer.setAutoplay(newState);
      void saveGuildConfig(guildId, services, {
        autoplay: newState,
      }).catch((error: unknown) => {
        services.observability.logger.warn(
          "[audio] autoplay preference save failed",
          {
            guildId,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      });
      if (newState && queue.state !== "playing") {
        if (member.voice.channel)
          await voicePlayer.connect(member.voice.channel);
        const next = queue.currentTrack ?? queue.next();
        if (next) await voicePlayer.playTrack(next, false);
        else if (voicePlayer.getLastTrack()) await voicePlayer.handleTrackEnd();
      }
      break;
    }
    case AudioCustomIds.Save: {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const current = queue.currentTrack;
      if (!current) {
        await replyEmpty(
          interaction,
          "No track",
          "Nothing is currently playing.",
        );
        return true;
      }
      if (services.db.audio) {
        await services.db.audio.saveTrack(interaction.user.id, current);
      }
      await replySuccess(
        interaction,
        "Track saved",
        `Saved **${current.title}** to your favorites.`,
      );
      return true;
    }
    case AudioCustomIds.PlayNow: {
      if (queue.tracks.length > 0) {
        const track = queue.skipto(queue.tracks.length);
        if (track) await voicePlayer.playTrack(track, false);
      }
      break;
    }
    case AudioCustomIds.Remove: {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (queue.tracks.length > 0) {
        queue.remove(queue.tracks.length - 1);
        await replySuccess(
          interaction,
          "Track removed",
          "Removed the track from the queue.",
        );
      } else {
        await replyEmpty(
          interaction,
          "Queue empty",
          "No up-next tracks to remove.",
        );
      }
      return true;
    }
    case AudioCustomIds.Similar:
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await handleSimilarAction(interaction, queue, voicePlayer);
      return true;
    default:
      return false;
  }

  await updateNowPlayingCard(interaction, queue, voicePlayer);
  return true;
}
