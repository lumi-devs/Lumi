import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { requireGuildId } from "@lumi/module-kit";
import {
  ephemeralCard,
  makeEmptyCard,
  makeErrorCard,
  makeInfoCard,
  makeListCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  type GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { getSuggestedBitrate } from "./bitrate.js";
import { AudioModuleName } from "./constants.js";
import { getShoukakuPlayer, isLavalinkAvailable } from "./lavalink.js";
import type { FilterPresetName } from "./lib/filters.js";
import { formatDuration, parseSeekPosition } from "./lib/format.js";
import type { LoopMode } from "./lib/types.js";
import { fetchLyrics } from "./lyrics.js";
import { deliverLyricsPanel } from "./lyricsPanel.js";
import { canControlAudio, validateVoiceAccess } from "./permissions.js";
import { resolveQueryOnline } from "./search.js";
import {
  getGuildQueue,
  getOrCreateGuildQueue,
  getVoicePlayer,
  saveGuildConfig,
} from "./service.js";
import {
  createBitratePromptCard,
  createNowPlayingCard,
  createPlaylistEnqueuedCard,
  createQueueCard,
  createTrackEnqueuedCard,
} from "./ui.js";

async function getMemberAndVoice(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  botVoiceId?: string | null,
): Promise<{ member: GuildMember; guildId: string } | null> {
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Server only",
          "Music commands can only be used in a server.",
        ),
      ),
    );
    return null;
  }

  if (!services.modules.isEnabled(guildId, AudioModuleName)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Module disabled",
          "The Audio module is disabled in this server.",
        ),
      ),
    );
    return null;
  }

  let member = interaction.member as GuildMember | null;
  if (!member?.voice) {
    member =
      (await interaction.guild?.members
        .fetch(interaction.user.id)
        .catch(() => null)) ?? null;
  }
  if (!member) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Member error", "Could not resolve server member."),
      ),
    );
    return null;
  }

  const voiceCheck = validateVoiceAccess(member, botVoiceId);
  if (!voiceCheck.allowed) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Voice error",
          voiceCheck.reason ?? "Voice check failed.",
        ),
      ),
    );
    return null;
  }

  const allowed = await canControlAudio(member, services, guildId, {
    channelId: interaction.channelId,
    guildOwnerId: interaction.guild?.ownerId ?? null,
    memberPermissions: interaction.memberPermissions ?? null,
  });
  if (!allowed) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Permission denied",
          "You need the `audio.control` permit to control music in this server.",
        ),
      ),
    );
    return null;
  }

  return { member, guildId };
}

export const playCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("play")
    .setDescription("Play a track or search query in your voice channel")
    .addStringOption((opt) =>
      opt
        .setName("query")
        .setDescription("Song title, artist, or URL to play")
        .setRequired(true),
    ),
  aliases: ["p"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    if (!isLavalinkAvailable()) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Audio server starting",
            "The music server is still starting up. Please try again in a few seconds.",
          ),
        ),
      );
      return;
    }

    await interaction.deferReply().catch(() => undefined);

    const query = interaction.options.getString("query", true);
    const resolved = await resolveQueryOnline(query, {
      id: ctx.member.id,
      tag: ctx.member.user.tag,
    });
    const tracks = resolved.isPlaylist ? resolved.tracks : resolved.tracks.slice(0, 1);
    if (tracks.length === 0) {
      await interaction.editReply(
        makeErrorCard(
          "No results",
          `Nothing matched **${query}**. Try a different search or paste a track link.`,
        ),
      );
      return;
    }

    const queue = await getOrCreateGuildQueue(ctx.guildId, services);
    const currentQueueLength = queue.tracks.length;
    const wasIdle = queue.state === "idle" && !queue.currentTrack;

    const added = queue.enqueue(tracks);
    const queuedTracks = tracks.slice(0, added);
    if (added === 0) {
      await interaction.editReply(
        makeErrorCard(
          "Queue full",
          "The queue is full. Clear some songs before adding more.",
        ),
      );
      return;
    }

    const voicePlayer = getVoicePlayer(ctx.guildId, services);
    voicePlayer.setTextChannelId(interaction.channelId);
    const voiceChannel = ctx.member.voice.channel;
    if (voiceChannel) {
      await voicePlayer.connect(voiceChannel);
      const player = getShoukakuPlayer(ctx.guildId);
      const isActuallyPlaying = Boolean(player?.track);
      if (wasIdle || !isActuallyPlaying) {
        const toPlay = queue.currentTrack ?? queuedTracks[0];
        if (toPlay) await voicePlayer.playTrack(toPlay, !wasIdle);
      }
    }
    const replyCard =
      queuedTracks.length > 1
        ? createPlaylistEnqueuedCard(
            queuedTracks,
            wasIdle ? 1 : currentQueueLength + 1,
            resolved.playlistName,
          )
        : wasIdle
          ? createNowPlayingCard(
              queue.getStats(),
              voicePlayer.isAutoplayEnabled(),
            )
          : createTrackEnqueuedCard(
              queuedTracks[0]!,
              currentQueueLength + 1,
              queue.tracks.length + 1,
            );
    const sent =
      interaction.deferred || interaction.replied
        ? await interaction.editReply(replyCard)
        : await interaction
            .reply(replyCard)
            .then(() => interaction.fetchReply());
    if (wasIdle && sent && queuedTracks.length === 1) {
      voicePlayer.setNowPlayingMessage(sent);
    }

    if (voiceChannel) {
      const suggestion = getSuggestedBitrate(
        voiceChannel.bitrate,
        voiceChannel.guild.maximumBitrate,
      );
      const me = voiceChannel.guild.members.me;
      if (
        suggestion &&
        me &&
        voiceChannel.permissionsFor(me)?.has(PermissionFlagsBits.ManageChannels)
      ) {
        await interaction
          .followUp(
            createBitratePromptCard(
              voiceChannel.id,
              suggestion.currentKbps,
              suggestion.targetBitrate,
              suggestion.targetKbps,
            ),
          )
          .catch(() => undefined);
      }
    }
  },
};

export const pauseCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Pause audio playback"),
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const queue = getGuildQueue(ctx.guildId, services);
    if (queue?.state !== "playing") {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Not playing", "Audio is not currently playing."),
        ),
      );
      return;
    }

    const paused = await getVoicePlayer(ctx.guildId, services).pause();
    if (!paused) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Not playing", "Audio is not currently playing."),
        ),
      );
      return;
    }
    await interaction.reply(
      makeSuccessCard("Paused", "Audio playback has been paused.", {
        subtitle: queue.currentTrack?.title,
      }),
    );
  },
};

export const resumeCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Resume paused audio playback"),
  aliases: ["unpause"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const queue = getGuildQueue(ctx.guildId, services);
    if (queue?.state !== "paused") {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Not paused", "Audio is not currently paused."),
        ),
      );
      return;
    }

    const resumed = await getVoicePlayer(ctx.guildId, services).resume();
    if (!resumed) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Not paused", "Audio is not currently paused."),
        ),
      );
      return;
    }
    await interaction.reply(
      makeSuccessCard("Resumed", "Audio playback has been resumed.", {
        subtitle: queue.currentTrack?.title,
      }),
    );
  },
};

export const skipCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Skip the current song or multiple songs")
    .addIntegerOption((opt) =>
      opt
        .setName("count")
        .setDescription("Number of songs to skip (default: 1)")
        .setMinValue(1)
        .setMaxValue(50)
        .setRequired(false),
    ),
  aliases: ["s", "next"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const queue = getGuildQueue(ctx.guildId, services);
    if (!queue || (!queue.currentTrack && queue.tracks.length === 0)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("No audio", "There are no songs in the queue to skip."),
        ),
      );
      return;
    }

    const count = interaction.options.getInteger("count") ?? 1;
    const voicePlayer = getVoicePlayer(ctx.guildId, services);
    const skipped = await voicePlayer.skip(count);
    if (skipped) {
      await interaction.reply(
        createNowPlayingCard(queue.getStats(), voicePlayer.isAutoplayEnabled()),
      );
    } else {
      await interaction.reply(
        makeSuccessCard("Queue finished", "Skipped to the end of the queue."),
      );
    }
  },
};

export const stopCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Stop audio playback and clear the queue"),
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    await getVoicePlayer(ctx.guildId, services).stop();
    await interaction.reply(
      makeSuccessCard("Stopped", "Audio playback stopped and queue cleared."),
    );
  },
};

export const leaveCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Leave the voice channel and clear the queue"),
  aliases: ["disconnect", "dc"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    if (!botVoiceId) {
      await interaction.reply(
        ephemeralCard(
          makeWarningCard(
            "Not Connected",
            "I am not connected to a voice channel.",
          ),
        ),
      );
      return;
    }
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    await getVoicePlayer(ctx.guildId, services).leave();
    await interaction.reply(
      makeSuccessCard(
        "Left Voice Channel",
        "Disconnected from voice and cleared the queue.",
      ),
    );
  },
};

export const nowPlayingCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("nowplaying")
    .setDescription("Show the currently playing song and interactive controls"),
  aliases: ["np"],
  async execute(interaction, services) {
    const guildId = requireGuildId(interaction.guildId);
    if (!guildId) return;

    const queue = getGuildQueue(guildId, services);
    if (!queue?.currentTrack) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Nothing playing",
            "No music is currently playing in this server.",
          ),
        ),
      );
      return;
    }

    const voicePlayer = getVoicePlayer(guildId, services);
    await interaction.reply(
      createNowPlayingCard(queue.getStats(), voicePlayer.isAutoplayEnabled()),
    );
  },
};

async function handleQueueView(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return;

  const queue = getGuildQueue(guildId, services);
  if (!queue) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "No queue",
          "There is no active music queue in this server.",
        ),
      ),
    );
    return;
  }

  const page = interaction.options.getInteger("page") ?? 1;
  await interaction.reply(
    createQueueCard(queue.getStats(), page, interaction.user.id),
  );
}

async function handleQueueClear(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const botVoiceId = interaction.guild?.members.me?.voice.channelId;
  const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
  if (!ctx) return;

  const queue = getGuildQueue(ctx.guildId, services);
  if (!queue || queue.tracks.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Queue empty", "There are no upcoming songs to clear."),
      ),
    );
    return;
  }

  const clearedCount = queue.tracks.length;
  queue.clear();
  await interaction.reply(
    makeSuccessCard(
      "Queue cleared",
      `Removed ${clearedCount} songs from the queue.`,
    ),
  );
}

async function handleQueueSkipto(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const botVoiceId = interaction.guild?.members.me?.voice.channelId;
  const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
  if (!ctx) return;

  const queue = getGuildQueue(ctx.guildId, services);
  if (!queue || queue.tracks.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Queue empty", "There are no upcoming songs in the queue."),
      ),
    );
    return;
  }

  const position = interaction.options.getInteger("position", true);
  if (position < 1 || position > queue.tracks.length) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Invalid position",
          `Please specify a position between 1 and ${queue.tracks.length}.`,
        ),
      ),
    );
    return;
  }

  const nextTrack = queue.skipto(position);
  const voicePlayer = getVoicePlayer(ctx.guildId, services);
  if (nextTrack) {
    await voicePlayer.playTrack(nextTrack);
  } else {
    await voicePlayer.stop();
  }
  await interaction.reply(
    makeSuccessCard(
      "Skipped to track",
      nextTrack
        ? `Now playing **${nextTrack.title}** by ${nextTrack.author}`
        : "Queue ended.",
      {
        subtitle: `Jumped to slot #${position}`,
      },
    ),
  );
}

async function handleQueueMove(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const botVoiceId = interaction.guild?.members.me?.voice.channelId;
  const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
  if (!ctx) return;

  const queue = getGuildQueue(ctx.guildId, services);
  if (!queue || queue.tracks.length < 2) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Queue too short",
          "Need at least 2 songs in queue to move.",
        ),
      ),
    );
    return;
  }

  const from = interaction.options.getInteger("from", true);
  const to = interaction.options.getInteger("to", true);

  if (
    from < 1 ||
    from > queue.tracks.length ||
    to < 1 ||
    to > queue.tracks.length ||
    from === to
  ) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Invalid move positions",
          `Provide distinct positions between 1 and ${queue.tracks.length}.`,
        ),
      ),
    );
    return;
  }

  const success = queue.move(from - 1, to - 1);
  if (success) {
    const movedTrack = queue.tracks[to - 1];
    await interaction.reply(
      makeSuccessCard(
        "Song moved",
        `Moved **${movedTrack?.title ?? "song"}** from #${from} to #${to}.`,
      ),
    );
  } else {
    await interaction.reply(
      ephemeralCard(makeErrorCard("Move failed", "Could not reorder queue.")),
    );
  }
}

async function handleQueueRemove(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const botVoiceId = interaction.guild?.members.me?.voice.channelId;
  const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
  if (!ctx) return;

  const queue = getGuildQueue(ctx.guildId, services);
  if (!queue || queue.tracks.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Queue empty",
          "There are no songs in the queue to remove.",
        ),
      ),
    );
    return;
  }

  const input = interaction.options.getString("position", true);
  const parsedSlots = input
    .split(/[, ]+/)
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => !Number.isNaN(n) && n >= 1 && n <= queue.tracks.length);

  if (parsedSlots.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Invalid slots",
          `Please specify valid slot numbers between 1 and ${queue.tracks.length}.`,
        ),
      ),
    );
    return;
  }

  const zeroIndices = parsedSlots.map((s) => s - 1);
  const removed = queue.remove(zeroIndices);

  await interaction.reply(
    makeSuccessCard(
      "Songs removed",
      removed.length === 1
        ? `Removed **${removed[0]?.title}** from the queue.`
        : `Removed **${removed.length} songs** from the queue.`,
    ),
  );
}

export const queueCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Manage and view the music queue")
    .addSubcommand((sub) =>
      sub
        .setName("view")
        .setDescription("View the current queue of upcoming songs")
        .addIntegerOption((opt) =>
          opt
            .setName("page")
            .setDescription("Page number")
            .setMinValue(1)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("clear")
        .setDescription("Clear all upcoming songs from the queue"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("skipto")
        .setDescription("Skip directly to a specific song number in the queue")
        .addIntegerOption((opt) =>
          opt
            .setName("position")
            .setDescription("Queue position number (1-based)")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("move")
        .setDescription("Move a song to a different position in the queue")
        .addIntegerOption((opt) =>
          opt
            .setName("from")
            .setDescription("Song position to move (1-based)")
            .setMinValue(1)
            .setRequired(true),
        )
        .addIntegerOption((opt) =>
          opt
            .setName("to")
            .setDescription("Target position in queue (1-based)")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription(
          "Remove one or multiple songs from the queue (e.g. 1 or 1, 3, 5)",
        )
        .addStringOption((opt) =>
          opt
            .setName("position")
            .setDescription(
              "Song number or comma-separated numbers (e.g. 2 or 1, 3, 5)",
            )
            .setRequired(true),
        ),
    ),
  aliases: ["list"],
  async execute(interaction, services) {
    const sub = interaction.options.getSubcommand(false) ?? "view";
    switch (sub) {
      case "view":
        return handleQueueView(interaction, services);
      case "clear":
        return handleQueueClear(interaction, services);
      case "skipto":
        return handleQueueSkipto(interaction, services);
      case "move":
        return handleQueueMove(interaction, services);
      case "remove":
        return handleQueueRemove(interaction, services);
    }
  },
};

export const loopCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("loop")
    .setDescription("Set the loop playback mode")
    .addStringOption((opt) =>
      opt
        .setName("mode")
        .setDescription("Loop mode")
        .setRequired(true)
        .addChoices(
          { name: "Off", value: "off" },
          { name: "Track (Repeat 1)", value: "track" },
          { name: "Queue (Repeat All)", value: "queue" },
        ),
    ),
  aliases: ["repeat"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const mode = interaction.options.getString("mode", true) as LoopMode;
    const queue = await getOrCreateGuildQueue(ctx.guildId, services);
    queue.setLoopMode(mode);

    const modeNames: Record<LoopMode, string> = {
      off: "Off",
      track: "Current track",
      queue: "Entire queue",
    };

    await interaction.reply(
      makeSuccessCard(
        "Loop mode set",
        `Looping is now set to \`${modeNames[mode]}\`.`,
      ),
    );
  },
};

export const shuffleCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("shuffle")
    .setDescription("Shuffle the upcoming songs in the queue"),
  aliases: ["shuff"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const queue = getGuildQueue(ctx.guildId, services);
    if (!queue || queue.tracks.length < 2) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Cannot shuffle",
            "Need at least 2 songs in the queue to shuffle.",
          ),
        ),
      );
      return;
    }

    queue.shuffle();
    await interaction.reply(
      makeSuccessCard(
        "Queue shuffled",
        `Shuffled ${queue.tracks.length} tracks.`,
      ),
    );
  },
};

export const filterCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("filter")
    .setDescription("Apply real-time DSP audio filters")
    .addStringOption((opt) =>
      opt
        .setName("preset")
        .setDescription("Filter preset to apply")
        .setRequired(true)
        .addChoices(
          { name: "Clear / Reset", value: "clear" },
          { name: "Bassboost: Low", value: "bassboostLow" },
          { name: "Bassboost: Medium", value: "bassboostMedium" },
          { name: "Bassboost: High", value: "bassboostHigh" },
          { name: "Nightcore (Speed + Pitch)", value: "nightcore" },
          { name: "Vaporwave (Slowed)", value: "vaporwave" },
          { name: "8D Audio (Rotating)", value: "eightD" },
          { name: "Tremolo (Pulsing)", value: "tremolo" },
          { name: "Vibrato", value: "vibrato" },
          { name: "Karaoke (Vocal Cut)", value: "karaoke" },
          { name: "Pop EQ", value: "pop" },
          { name: "Soft EQ", value: "soft" },
          { name: "Treble EQ", value: "treble" },
        ),
    ),
  aliases: ["filters", "eq"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const preset = interaction.options.getString(
      "preset",
      true,
    ) as FilterPresetName;
    const voicePlayer = getVoicePlayer(ctx.guildId, services);
    await voicePlayer.setFilter(preset);

    await interaction.reply(
      makeSuccessCard(
        "Audio filter applied",
        `Applied audio filter: \`${preset}\``,
      ),
    );
  },
};

export const autoplayCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("autoplay")
    .setDescription("Toggle smart recommendation autoplay when the queue ends"),
  aliases: ["ap"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const voicePlayer = getVoicePlayer(ctx.guildId, services);
    const newState = !voicePlayer.isAutoplayEnabled();
    voicePlayer.setAutoplay(newState);
    await saveGuildConfig(ctx.guildId, services, { autoplay: newState });
    if (newState) {
      const queue = await getOrCreateGuildQueue(ctx.guildId, services);
      const voiceChannel = ctx.member.voice.channel;
      if (voiceChannel) {
        await voicePlayer.connect(voiceChannel);
      }
      if (!queue.currentTrack || queue.state !== "playing") {
        const next = queue.currentTrack ?? queue.next();
        if (next) {
          await voicePlayer.playTrack(next);
        } else {
          await voicePlayer.handleTrackEnd();
        }
      }
    }
    await interaction.reply(
      makeSuccessCard(
        "Autoplay toggled",
        `Smart autoplay is now **${newState ? "on" : "off"}**. ${newState ? "Tracks queue automatically when the queue ends." : "The queue will stop when it ends."}`,
      ),
    );
  },
};

export const volumeCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("volume")
    .setDescription("Show or change the playback volume (0-100)")
    .addIntegerOption((opt) =>
      opt
        .setName("value")
        .setDescription("Exact volume percentage (0-100)")
        .setMinValue(0)
        .setMaxValue(100)
        .setRequired(false),
    )
    .addStringOption((opt) =>
      opt
        .setName("direction")
        .setDescription("Step the volume up or down")
        .setRequired(false)
        .addChoices({ name: "Up", value: "up" }, { name: "Down", value: "down" }),
    )
    .addIntegerOption((opt) =>
      opt
        .setName("amount")
        .setDescription("Step size in percent (default: 10)")
        .setMinValue(1)
        .setMaxValue(50)
        .setRequired(false),
    ),
  aliases: ["vol"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const value = interaction.options.getInteger("value");
    const direction = interaction.options.getString("direction");
    const amount = interaction.options.getInteger("amount") ?? 10;
    const queue = await getOrCreateGuildQueue(ctx.guildId, services);
    const voicePlayer = getVoicePlayer(ctx.guildId, services);

    if (value === null && !direction) {
      await interaction.reply(
        makeInfoCard(
          "Current volume",
          `Playback volume is **${queue.volume}%**. Use \`/volume value:50\` or \`/volume direction:up\` to change it.`,
        ),
      );
      return;
    }

    const target =
      value !== null
        ? value
        : direction === "up"
          ? queue.volume + amount
          : queue.volume - amount;
    const applied = await voicePlayer.setVolume(target);
    await interaction.reply(
      makeSuccessCard("Volume updated", `Playback volume is now **${applied}%**.`, {
        subtitle: queue.currentTrack?.title,
      }),
    );
  },
};

export const seekCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("seek")
    .setDescription("Seek to a position in the current track")
    .addStringOption((opt) =>
      opt
        .setName("position")
        .setDescription("Seconds (90) or a timestamp (1:30, 1:02:03)")
        .setRequired(true),
    ),
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const queue = getGuildQueue(ctx.guildId, services);
    const current = queue?.currentTrack;
    if (!current) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Not playing", "There is no track to seek within."),
        ),
      );
      return;
    }

    const target = parseSeekPosition(
      interaction.options.getString("position", true),
    );
    if (target === null) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Invalid position",
            "Use seconds (`90`) or a timestamp (`1:30` or `1:02:03`).",
          ),
        ),
      );
      return;
    }
    if (current.durationMs <= 0) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Cannot seek", "Live streams cannot be seeked."),
        ),
      );
      return;
    }
    if (target > current.durationMs) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Position out of range",
            `**${current.title}** is only \`${formatDuration(current.durationMs)}\` long.`,
          ),
        ),
      );
      return;
    }

    const applied = await getVoicePlayer(ctx.guildId, services).seek(target);
    await interaction.reply(
      makeSuccessCard(
        "Seeked",
        `Jumped to \`${formatDuration(applied)}\` in **${current.title}**.`,
      ),
    );
  },
};

export const previousCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("previous")
    .setDescription("Play the previous track from the history"),
  aliases: ["prev", "back"],
  async execute(interaction, services) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const queue = getGuildQueue(ctx.guildId, services);
    if (!queue?.currentTrack) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Not playing", "There is no track playing."),
        ),
      );
      return;
    }

    const voicePlayer = getVoicePlayer(ctx.guildId, services);
    const previous = await voicePlayer.previous();
    if (!previous) {
      await interaction.reply(
        ephemeralCard(
          makeEmptyCard(
            "No previous track",
            "Nothing has played before this track in this session.",
          ),
        ),
      );
      return;
    }
    await interaction.reply(
      createNowPlayingCard(queue.getStats(), voicePlayer.isAutoplayEnabled()),
    );
  },
};

async function handleSavedSave(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return;

  const queue = getGuildQueue(guildId, services);
  if (!queue?.currentTrack) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Not playing", "No song is currently playing to save."),
      ),
    );
    return;
  }

  const current = queue.currentTrack;
  if (services.db.audio) {
    await services.db.audio.saveTrack(interaction.user.id, current);
  }

  await interaction.reply({
    content: `❤️ Saved **[${current.title}](${current.uri})** by \`${current.author}\` to your favorites! Use \`/saved list\` to view and replay anytime.`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleSavedList(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  if (!services.db.audio) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Unavailable",
          "Saved tracks database not initialized.",
        ),
      ),
    );
    return;
  }

  const shouldPlay = interaction.options.getBoolean("play") ?? false;
  const saved = await services.db.audio.getSavedTracks(interaction.user.id, 25);

  if (saved.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeInfoCard(
          "Saved tracks",
          "You have no saved tracks yet.\nUse `/saved save` while a song is playing!",
        ),
      ),
    );
    return;
  }

  if (shouldPlay) {
    const botVoiceId = interaction.guild?.members.me?.voice.channelId;
    const ctx = await getMemberAndVoice(interaction, services, botVoiceId);
    if (!ctx) return;

    const queue = await getOrCreateGuildQueue(ctx.guildId, services);
    const voicePlayer = getVoicePlayer(ctx.guildId, services);
    if (ctx.member.voice.channel) {
      await voicePlayer.connect(ctx.member.voice.channel);
    }

    const wasIdle = queue.state === "idle" && !queue.currentTrack;
    for (const t of saved) {
      queue.enqueue({
        id: t.id,
        title: t.title,
        author: t.author,
        durationMs: t.durationMs,
        uri: t.uri,
        artworkUrl: t.artworkUrl ?? undefined,
        requesterId: interaction.user.id,
        requesterTag: interaction.user.tag,
      });
    }

    const player = getShoukakuPlayer(ctx.guildId);
    const isActuallyPlaying = Boolean(player?.track);
    if ((wasIdle || !isActuallyPlaying) && queue.currentTrack) {
      await voicePlayer.playTrack(queue.currentTrack);
    }

    await interaction.reply(
      makeSuccessCard(
        "Queueing favorites",
        `Enqueued **${saved.length} tracks** from your saved library.`,
      ),
    );
    return;
  }

  const items = saved.map(
    (
      t: { title: string; uri: string; author: string; durationMs: number },
      i: number,
    ) =>
      `\`${i + 1}.\` **[${t.title}](${t.uri})** by \`${t.author}\` (\`${formatDuration(t.durationMs)}\`)`,
  );

  await interaction.reply(
    makeListCard(`❤️ ${interaction.user.username}'s saved tracks`, items, {
      subtitle: "Queue them all with `/saved list play:true`",
      footer: `${saved.length} saved track${saved.length === 1 ? "" : "s"}`,
    }),
  );
}

async function handleSavedHistory(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) return;

  if (!services.db.audio) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Unavailable", "History database not initialized."),
      ),
    );
    return;
  }

  const history = await services.db.audio.getHistory(guildId, 15);
  if (history.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeInfoCard("Audio history", "No tracks have been played yet."),
      ),
    );
    return;
  }

  const items = history.map(
    (h, i) =>
      `\`${i + 1}.\` **[${h.title}](${h.uri})** by \`${h.author}\` • <t:${Math.floor(h.playedAt.getTime() / 1000)}:R>`,
  );

  await interaction.reply(makeListCard("📜 Recently played tracks", items));
}

export const savedCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("saved")
    .setDescription("Manage your saved tracks and view playback history")
    .addSubcommand((sub) =>
      sub
        .setName("list")
        .setDescription("View or play your saved favorite tracks")
        .addBooleanOption((opt) =>
          opt
            .setName("play")
            .setDescription("Instantly enqueue all your saved tracks")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("save")
        .setDescription(
          "Save the currently playing song to your personal library",
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("history")
        .setDescription("View the recently played tracks in this server"),
    ),
  aliases: ["favorites", "likes"],
  async execute(interaction, services) {
    const sub = interaction.options.getSubcommand(false) ?? "list";
    switch (sub) {
      case "list":
        return handleSavedList(interaction, services);
      case "save":
        return handleSavedSave(interaction, services);
      case "history":
        return handleSavedHistory(interaction, services);
    }
  },
};
export const lyricsCommand: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("lyrics")
    .setDescription(
      "View lyrics for the currently playing song or search query",
    )
    .addStringOption((opt) =>
      opt
        .setName("query")
        .setDescription("Song title or artist to search lyrics for")
        .setRequired(false),
    ),
  aliases: ["ly"],
  async execute(interaction, services) {
    const guildId = requireGuildId(interaction.guildId);
    if (!guildId) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const query = interaction.options.getString("query");

    let title: string | undefined;
    let artist: string | undefined;

    if (query) {
      title = query;
    } else {
      const queue = getGuildQueue(guildId, services);
      const current = queue?.currentTrack;
      if (!current) {
        await interaction.editReply(
          makeEmptyCard(
            "No song playing",
            "Specify a song name to search lyrics for with `/lyrics query:<song>`.",
          ),
        );
        return;
      }
      title = current.title;
      artist = current.author;
    }

    const res = await fetchLyrics(title, artist);
    if (!res?.lyrics) {
      await interaction.editReply(
        makeEmptyCard(
          "Lyrics not found",
          `Could not find lyrics for "${title}".`,
        ),
      );
      return;
    }

    await deliverLyricsPanel(interaction, services, guildId, res, !query);
  },
};

export const audioCommands = [
  playCommand,
  pauseCommand,
  resumeCommand,
  skipCommand,
  stopCommand,
  leaveCommand,
  nowPlayingCommand,
  queueCommand,
  loopCommand,
  shuffleCommand,
  filterCommand,
  volumeCommand,
  seekCommand,
  previousCommand,
  autoplayCommand,
  savedCommand,
  lyricsCommand,
];
