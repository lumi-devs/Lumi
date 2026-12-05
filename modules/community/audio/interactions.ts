import {
  type AudioQueue,
  type AudioTrack,
  type FilterPresetName,
  FilterPresets,
} from "@lumi/audio";
import { requireGuildId } from "@lumi/foundation";
import type { ModuleServices } from "@lumi/module-kit";
import {
  type CardReply,
  ephemeralCard,
  makeEmptyCard,
  makeErrorCard,
  makeSuccessCard,
} from "@lumi/ui";
import {
  ActionRowBuilder,
  type ButtonInteraction,
  type GuildMember,
  type Interaction,
  MessageFlags,
  ModalBuilder,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { AudioCustomIds, AudioModuleName } from "./constants.js";
import { fetchLyrics } from "./lyrics.js";
import { canControlAudio, validateVoiceAccess } from "./permissions.js";
import type { GuildVoicePlayer } from "./player.js";
import { getMusicRecommendations, resolveTrackOnline } from "./search.js";
import {
  getGuildConfig,
  getGuildQueue,
  getVoicePlayer,
  saveGuildConfig,
} from "./service.js";
import {
  createFilterSelectCard,
  createLyricsCard,
  createNowPlayingCard,
  createQueueCard,
} from "./ui.js";

type AudioComponentInteraction =
  ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;

const MORE_ACTION_MAP: Record<string, string> = {
  loop: AudioCustomIds.Loop,
  shuffle: AudioCustomIds.Shuffle,
  save: AudioCustomIds.Save,
  vol_set: AudioCustomIds.VolumeSet,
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
  await interaction
    .reply({
      ...card,
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    })
    .catch(() => undefined);
}

function replyError(
  interaction: AudioComponentInteraction,
  title: string,
  description: string,
): Promise<void> {
  return replyEphemeral(
    interaction,
    ephemeralCard(makeErrorCard(title, description)),
  );
}

function replyEmpty(
  interaction: AudioComponentInteraction,
  title: string,
  description: string,
): Promise<void> {
  return replyEphemeral(
    interaction,
    ephemeralCard(makeEmptyCard(title, description)),
  );
}

function replySuccess(
  interaction: AudioComponentInteraction,
  title: string,
  description: string,
): Promise<void> {
  return replyEphemeral(
    interaction,
    ephemeralCard(makeSuccessCard(title, description)),
  );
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
      "No Track",
      "No track found for this player card.",
    );
    return;
  }

  const result = await fetchLyrics(track.title, track.author);
  if (result?.lyrics) {
    await interaction.editReply(
      createLyricsCard(result.title, result.artist, result.lyrics),
    );
    return;
  }

  await replyEmpty(
    interaction,
    "Lyrics Not Found",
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
      "No Track Playing",
      "There is no song currently playing to find recommendations for.",
    );
    return;
  }

  const selected = interaction.isStringSelectMenu()
    ? interaction.values[0]
    : "rec";
  const mode = selected === "artist" ? "artist" : "mix";

  try {
    const queries = await getMusicRecommendations(
      current.title,
      current.author,
      mode,
    );
    const resolved = await Promise.all(
      queries.slice(0, 5).map((q) =>
        resolveTrackOnline(q, {
          id: interaction.user.id,
          tag: interaction.user.tag,
        }).catch(() => null),
      ),
    );
    const candidates = resolved.filter((t): t is AudioTrack => t !== null);

    if (candidates.length === 0) {
      await replyEmpty(
        interaction,
        "No Similar Tracks",
        "Couldn't find matching tracks for this song.",
      );
      return;
    }

    let added = 0;
    for (const track of candidates) {
      if (queue.enqueue(track)) added++;
    }
    const label = mode === "artist" ? current.author : "Related Mix";
    await replySuccess(
      interaction,
      "Queued Recommendations",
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
      "Recommendation Error",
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
    await interaction.update(card).catch(() => undefined);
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

function buildVolumeModal(currentVolume: number): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId("volume_value")
    .setLabel("Volume (0 - 100%)")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("e.g. 50")
    .setValue(String(currentVolume))
    .setMinLength(1)
    .setMaxLength(3)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(AudioCustomIds.VolumeModal)
    .setTitle("Audio Volume Settings")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(input),
    );
}

export async function handleAudioInteraction(
  interaction: Interaction,
  services: ModuleServices,
): Promise<boolean> {
  if (
    !interaction.isButton() &&
    !interaction.isStringSelectMenu() &&
    !interaction.isModalSubmit()
  ) {
    return false;
  }
  if (!interaction.customId.startsWith("audio:")) return false;

  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return false;

  if (!services.modules.isEnabled(guildId, AudioModuleName)) {
    await replyError(
      interaction,
      "Module Disabled",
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

  const botVoiceId = interaction.guild?.members.me?.voice.channelId;
  const voiceCheck = validateVoiceAccess(member, botVoiceId);
  if (!voiceCheck.allowed) {
    await replyError(
      interaction,
      "Voice Error",
      voiceCheck.reason ?? "Voice check failed.",
    );
    return true;
  }

  const config = await getGuildConfig(guildId, services);
  if (!canControlAudio(member, config)) {
    await replyError(
      interaction,
      "Access Denied",
      "You do not have the DJ role required to control audio playback.",
    );
    return true;
  }

  const queue = getGuildQueue(guildId, services);
  if (!queue) {
    await replyError(
      interaction,
      "No Audio",
      "There is no active music queue in this server.",
    );
    return true;
  }

  const voicePlayer = getVoicePlayer(guildId, services);

  if (
    interaction.isButton() &&
    (interaction.customId.startsWith("audio:queue_prev_") ||
      interaction.customId.startsWith("audio:queue_next_"))
  ) {
    const pageNum = Number.parseInt(
      interaction.customId.split("_").pop() ?? "1",
      10,
    );
    await interaction
      .update(createQueueCard(queue.getStats(), pageNum))
      .catch(() => undefined);
    return true;
  }

  const actionId =
    interaction.customId === AudioCustomIds.More &&
    interaction.isStringSelectMenu()
      ? (MORE_ACTION_MAP[interaction.values[0] ?? ""] ?? interaction.customId)
      : interaction.customId;

  switch (actionId) {
    case AudioCustomIds.PlayPause:
      if (queue.state === "playing") {
        queue.pause();
        voicePlayer.pause();
      } else if (queue.state === "paused") {
        queue.resume();
        voicePlayer.resume();
      }
      break;
    case AudioCustomIds.Skip: {
      const next = queue.skip();
      if (next) void voicePlayer.playTrack(next, false);
      else voicePlayer.stop();
      break;
    }
    case AudioCustomIds.Stop:
      queue.stop();
      voicePlayer.stop();
      break;
    case AudioCustomIds.Loop:
      queue.setLoopMode(NEXT_LOOP_MODE[queue.loopMode]);
      break;
    case AudioCustomIds.Shuffle:
      queue.shuffle();
      break;
    case AudioCustomIds.VolumeSet:
      if (!interaction.isModalSubmit()) {
        await interaction.showModal(buildVolumeModal(queue.volume));
      }
      return true;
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
          "Invalid Profile",
          "Unknown audio profile.",
        );
        return true;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        await voicePlayer.setFilter(preset);
        await replySuccess(
          interaction,
          "Audio Profile Applied",
          `Applied the **${preset}** DSP profile.`,
        );
      } catch (err) {
        await replyError(
          interaction,
          "Profile Error",
          `Failed to apply **${preset}**: ${(err as Error).message}`,
        );
      }
      return true;
    }
    case AudioCustomIds.VolumeModal: {
      if (!interaction.isModalSubmit()) return false;
      const raw = interaction.fields.getTextInputValue("volume_value").trim();
      const parsed = Number.parseInt(raw, 10);
      if (
        !Number.isFinite(parsed) ||
        parsed < 0 ||
        parsed > 100 ||
        String(parsed) !== raw
      ) {
        await replyError(
          interaction,
          "Invalid Volume",
          "Please enter a whole number between `0` and `100`.",
        );
        return true;
      }
      const applied = queue.setVolume(parsed);
      voicePlayer.setVolume(applied);
      if (interaction.message?.editable) {
        await interaction.message
          .edit(
            createNowPlayingCard(
              queue.getStats(),
              voicePlayer.isAutoplayEnabled(),
            ),
          )
          .catch(() => undefined);
      }
      await replySuccess(
        interaction,
        "Volume Updated",
        `Volume set to **${applied}%**.`,
      );
      return true;
    }
    case AudioCustomIds.Autoplay: {
      const newState = !voicePlayer.isAutoplayEnabled();
      voicePlayer.setAutoplay(newState);
      void saveGuildConfig(guildId, services, { autoplay: newState });
      if (newState && queue.state !== "playing") {
        if (member.voice.channel)
          await voicePlayer.connect(member.voice.channel);
        const next = queue.currentTrack ?? queue.next();
        if (next) void voicePlayer.playTrack(next, false);
        else if (voicePlayer.getLastTrack()) void voicePlayer.handleTrackEnd();
      }
      break;
    }
    case AudioCustomIds.Save: {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const current = queue.currentTrack;
      if (!current) {
        await replyEmpty(
          interaction,
          "No Track",
          "Nothing is currently playing.",
        );
        return true;
      }
      if (services.helpers.audio) {
        await services.helpers.audio.saveTrack(interaction.user.id, current);
      }
      await replySuccess(
        interaction,
        "Saved Track",
        `Saved **${current.title}** to your favorites.`,
      );
      return true;
    }
    case AudioCustomIds.PlayNow: {
      if (queue.tracks.length > 0) {
        const track = queue.skipto(queue.tracks.length);
        if (track) void voicePlayer.playTrack(track, false);
      }
      break;
    }
    case AudioCustomIds.Remove: {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (queue.tracks.length > 0) {
        queue.remove(queue.tracks.length - 1);
        await replySuccess(
          interaction,
          "Removed Track",
          "Removed the track from the queue.",
        );
      } else {
        await replyEmpty(
          interaction,
          "Empty Queue",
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
