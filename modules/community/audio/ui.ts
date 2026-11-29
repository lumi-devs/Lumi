import {
  type AudioQueueStats,
  type AudioTrack,
  formatDuration,
} from "@lumi/audio";
import type { CardReply } from "@lumi/ui";
import {
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from "discord.js";
import { AudioCustomIds, DefaultAlbumArtwork } from "./constants.js";

export type AudioCardPayload = CardReply;

export function createNowPlayingCard(
  stats: AudioQueueStats,
  isAutoplay = false,
): AudioCardPayload {
  const container = new ContainerBuilder();
  const current = stats.currentTrack;

  if (!current) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "## 📻 Music Player\nNothing is currently playing.\nUse `/play <query>` to queue a track.",
      ),
    );
    return {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      allowedMentions: { parse: [] },
    };
  }

  const isPaused = stats.state === "paused";
  const source = current.uri.includes("spotify")
    ? "Spotify"
    : current.uri.includes("soundcloud")
      ? "SoundCloud"
      : "YouTube";

  const requesterMention = current.requesterId
    ? `<@${current.requesterId}>`
    : current.requesterTag;

  const loopLabel =
    stats.loopMode === "track"
      ? "Loop: 1"
      : stats.loopMode === "queue"
        ? "Loop: All"
        : "Loop: Off";

  const mainSection = new SectionBuilder()
    .setThumbnailAccessory(
      new ThumbnailBuilder().setURL(current.artworkUrl ?? DefaultAlbumArtwork),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## 📻 Now Playing\n[${current.title}](${current.uri})\nby \`${current.author}\` • ${source}\n\nDuration: \`${formatDuration(current.durationMs)}\` • Requested by ${requesterMention}\n🔊 Volume: \`${stats.volume}%\` • ${loopLabel}`,
      ),
    );

  container.addSectionComponents(mainSection);

  // Row 1: Core Playback Controls
  container.addActionRowComponents((builder) =>
    builder.addComponents(
      new ButtonBuilder()
        .setCustomId(AudioCustomIds.PlayPause)
        .setLabel(isPaused ? "Resume" : "Pause")
        .setStyle(isPaused ? ButtonStyle.Success : ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(AudioCustomIds.Skip)
        .setLabel("Skip")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(stats.queueLength === 0 && stats.loopMode === "off"),
      new ButtonBuilder()
        .setCustomId(AudioCustomIds.Stop)
        .setLabel("Stop")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(AudioCustomIds.Loop)
        .setLabel(loopLabel)
        .setStyle(stats.loopMode !== "off" ? ButtonStyle.Success : ButtonStyle.Secondary),
    ),
  );

  // Row 2: Secondary Controls
  container.addActionRowComponents((builder) =>
    builder.addComponents(
      new ButtonBuilder()
        .setCustomId(AudioCustomIds.Shuffle)
        .setLabel("Shuffle")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(stats.queueLength < 2),
      new ButtonBuilder()
        .setCustomId(AudioCustomIds.Save)
        .setLabel("Save Track")
        .setStyle(ButtonStyle.Secondary)
        .setEmoji("💾"),
      new ButtonBuilder()
        .setCustomId(AudioCustomIds.Lyrics)
        .setLabel("Lyrics")
        .setStyle(ButtonStyle.Secondary)
        .setEmoji("📜"),
      new ButtonBuilder()
        .setCustomId(AudioCustomIds.Autoplay)
        .setLabel(isAutoplay ? "Autoplay: On" : "Autoplay: Off")
        .setStyle(isAutoplay ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setEmoji("📻"),
    ),
  );

  // Row 3: Similar Songs Select Menu
  container.addActionRowComponents((builder) =>
    builder.addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(AudioCustomIds.Similar)
        .setPlaceholder("✨ Queue similar recommendations...")
        .addOptions(
          {
            label: `More by ${current.author.slice(0, 50)}`,
            value: `artist_${current.id}`,
            description: "Search and queue more tracks by this artist",
            emoji: "🎵",
          },
          {
            label: "Recommended Mix",
            value: `rec_${current.id}`,
            description: "Queue top related recommendation stream",
            emoji: "✨",
          },
        ),
    ),
  );

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

export function createTrackEnqueuedCard(
  track: AudioTrack,
  position: number,
  queueLength: number,
): AudioCardPayload {
  const container = new ContainerBuilder();
  const requester = track.requesterId
    ? `<@${track.requesterId}>`
    : track.requesterTag;

  const section = new SectionBuilder()
    .setThumbnailAccessory(
      new ThumbnailBuilder().setURL(track.artworkUrl ?? DefaultAlbumArtwork),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## ➕ Added to Queue\n` +
          `[${track.title}](${track.uri})\n` +
          `by \`${track.author}\`\n\n` +
          `Position: \`#${position || 1}\` (Total: \`${queueLength}\`) • Duration: \`${formatDuration(track.durationMs)}\`\n` +
          `Requested by ${requester}`,
      ),
    );

  container.addSectionComponents(section);

  const playNowBtn = new ButtonBuilder()
    .setCustomId(AudioCustomIds.PlayNow)
    .setLabel("Play Now")
    .setStyle(ButtonStyle.Success)
    .setEmoji("▶");

  const removeBtn = new ButtonBuilder()
    .setCustomId(AudioCustomIds.Remove)
    .setLabel("Remove")
    .setStyle(ButtonStyle.Danger)
    .setEmoji("🗑");

  container.addActionRowComponents((builder) =>
    builder.addComponents(playNowBtn, removeBtn),
  );

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

export function createPlaylistEnqueuedCard(
  tracks: AudioTrack[],
  queueLength: number,
): AudioCardPayload {
  const container = new ContainerBuilder();
  const firstTrack = tracks[0];
  const totalDuration = tracks.reduce((acc, t) => acc + t.durationMs, 0);

  if (firstTrack?.artworkUrl) {
    const section = new SectionBuilder()
      .setThumbnailAccessory(
        new ThumbnailBuilder().setURL(firstTrack.artworkUrl),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `## 📑 Enqueued Playlist\n` +
            `Added **${tracks.length}** tracks to the queue\n\n` +
            `Total Duration: \`${formatDuration(totalDuration)}\` • Starting at position \`#${queueLength - tracks.length + 1}\``,
        ),
      );
    container.addSectionComponents(section);
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## 📑 Enqueued Playlist\n` +
          `Added **${tracks.length}** tracks to the queue\n\n` +
          `Total Duration: \`${formatDuration(totalDuration)}\` • Starting at position \`#${queueLength - tracks.length + 1}\``,
      ),
    );
  }

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

export function createQueueCard(
  stats: AudioQueueStats,
  page = 1,
): AudioCardPayload {
  const container = new ContainerBuilder();
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(stats.queueLength / pageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);

  const startIndex = (currentPage - 1) * pageSize;
  const currentTracks = stats.tracks.slice(startIndex, startIndex + pageSize);

  const currentDesc = stats.currentTrack
    ? `**Now Playing:** [${stats.currentTrack.title}](${stats.currentTrack.uri}) (\`${formatDuration(stats.currentTrack.durationMs)}\`)\n\n`
    : "No track currently playing.\n\n";

  let trackList: string;
  if (currentTracks.length === 0 && !stats.currentTrack) {
    trackList = "Queue is empty. Use `/play <query>` to queue tracks.";
  } else if (currentTracks.length === 0) {
    trackList = "";
  } else {
    const lines = new Array<string>(currentTracks.length);
    for (let i = 0; i < currentTracks.length; i++) {
      const t = currentTracks[i];
      lines[i] = `\`${startIndex + i + 1}.\` [${t.title}](${t.uri}) - \`${formatDuration(t.durationMs)}\` (by <@${t.requesterId}>) `;
    }
    trackList = lines.join("\n");
  }

  const loopLabel =
    stats.loopMode === "track"
      ? "Loop: 1"
      : stats.loopMode === "queue"
        ? "Loop: All"
        : "Loop: Off";

  const totalDuration = stats.tracks.reduce((acc, t) => acc + t.durationMs, 0);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 📑 Server Music Queue\n${currentDesc}**Up Next:**\n${trackList}\n\nPage \`${currentPage}/${totalPages}\` • Total Tracks: \`${stats.queueLength}\` • Queue Duration: \`${formatDuration(totalDuration)}\` • ${loopLabel}`,
    ),
  );

  if (totalPages > 1) {
    container.addActionRowComponents((builder) =>
      builder.addComponents(
        new ButtonBuilder()
          .setCustomId(`audio:queue_prev_${currentPage - 1}`)
          .setLabel("◀ Previous")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(currentPage <= 1),
        new ButtonBuilder()
          .setCustomId(`audio:queue_next_${currentPage + 1}`)
          .setLabel("Next ▶")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(currentPage >= totalPages),
      ),
    );
  }

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

export function createLyricsCard(
  title: string,
  artist: string,
  lyrics: string,
): AudioCardPayload {
  const container = new ContainerBuilder();

  // Discord TextDisplay component character limit is 4000
  const maxLyricsLength = 3500;
  const truncatedLyrics =
    lyrics.length > maxLyricsLength
      ? `${lyrics.slice(0, maxLyricsLength)}...\n\n*(lyrics truncated)*`
      : lyrics;

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 📜 Lyrics · ${title}\n` +
        `by \`${artist}\`\n\n` +
        `${truncatedLyrics}`,
    ),
  );

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}
