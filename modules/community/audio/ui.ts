import {
  type CardReply,
  createActionButton,
  createStringSelectMenu,
  row,
} from "@lumi/ui";
import {
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from "discord.js";
import { AudioCustomIds, DefaultAlbumArtwork } from "./constants.js";
import { formatDuration } from "./lib/format.js";
import type { AudioQueueStats, AudioTrack } from "./lib/types.js";

type AudioCardPayload = CardReply;

function wrapContainer(container: ContainerBuilder): AudioCardPayload {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

const LOOP_LABELS: Record<AudioQueueStats["loopMode"], string> = {
  track: "Loop: 1",
  queue: "Loop: All",
  off: "Loop: Off",
};

function formatRequester(track: AudioTrack): string {
  if (track.requesterId === "autoplay") return "Autoplay";
  return track.requesterId && /^\d+$/.test(track.requesterId)
    ? `<@${track.requesterId}>`
    : track.requesterTag;
}

const PARTIALS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"] as const;

function createProgressBar(
  positionMs: number,
  durationMs: number,
  size = 20,
): string {
  const ratio =
    durationMs > 0 ? Math.min(Math.max(positionMs / durationMs, 0), 1) : 0;
  const eighths = Math.round(ratio * size * 8);
  const full = Math.floor(eighths / 8);
  const rem = eighths % 8;
  const empty = size - full - (rem ? 1 : 0);
  return `${"█".repeat(full)}${PARTIALS[rem] ?? ""}${"░".repeat(empty)}`;
}

function buildNowPlayingControls(stats: AudioQueueStats, isAutoplay: boolean) {
  const isPaused = stats.state === "paused";
  const canAdvance =
    stats.queueLength > 0 || stats.loopMode !== "off" || isAutoplay;

  const primaryRow = row(
    createActionButton({
      customId: AudioCustomIds.PlayPause,
      emoji: "⏯️",
      style: isPaused ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    createActionButton({
      customId: AudioCustomIds.Previous,
      emoji: "⏮️",
      style: ButtonStyle.Secondary,
    }),
    createActionButton({
      customId: AudioCustomIds.Skip,
      emoji: "⏭️",
      style: ButtonStyle.Secondary,
      disabled: !canAdvance,
    }),
    createActionButton({
      customId: AudioCustomIds.Stop,
      emoji: "⏹️",
      style: ButtonStyle.Danger,
    }),
  );

  const transportRow = row(
    createActionButton({
      customId: AudioCustomIds.VolumeDown,
      emoji: "🔉",
      style: ButtonStyle.Secondary,
      disabled: stats.volume <= 0,
    }),
    createActionButton({
      customId: AudioCustomIds.VolumeUp,
      emoji: "🔊",
      style: ButtonStyle.Secondary,
      disabled: stats.volume >= 100,
    }),
    createActionButton({
      customId: AudioCustomIds.SeekBack,
      emoji: "⏪",
      style: ButtonStyle.Secondary,
    }),
    createActionButton({
      customId: AudioCustomIds.SeekForward,
      emoji: "⏩",
      style: ButtonStyle.Secondary,
    }),
  );

  return [primaryRow, transportRow];
}

function buildMoreActionsRow(author: string) {
  return row(
    createStringSelectMenu({
      customId: AudioCustomIds.More,
      placeholder: "More actions...",
      options: [
        {
          label: "Loop Mode",
          value: "loop",
          emoji: "🔁",
          description: "Cycle loop mode (Off / Track / Queue)",
        },
        {
          label: "Shuffle Queue",
          value: "shuffle",
          emoji: "🔀",
          description: "Randomize upcoming tracks",
        },
        {
          label: "Toggle Autoplay",
          value: "autoplay",
          emoji: "♾️",
          description: "Keep playing related tracks when the queue ends",
        },
        {
          label: "Recommended Mix",
          value: "rec",
          emoji: "✨",
          description: "Queue tracks related to this song",
        },
        {
          label: `More by ${author.slice(0, 50)}`,
          value: "artist",
          emoji: "🎤",
          description: "Queue more from this artist",
        },
        {
          label: "Save Track",
          value: "save",
          emoji: "💾",
          description: "Add to your favorites",
        },
        {
          label: "View Lyrics",
          value: "lyrics",
          emoji: "📝",
          description: "Show lyrics for this track",
        },
        {
          label: "Audio Profiles / DSP",
          value: "filters",
          emoji: "🎛️",
          description: "Apply bassboost, nightcore, 8D, or EQ presets",
        },
      ],
    }),
  );
}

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
    return wrapContainer(container);
  }

  const isPaused = stats.state === "paused";
  const titleLine = current.uri
    ? `[${current.title}](${current.uri})`
    : current.title;
  const pos = Math.max(0, Math.min(stats.positionMs, current.durationMs));
  const progress = createProgressBar(pos, current.durationMs);
  const statusLine = isPaused
    ? `-# ⏸️ Paused  ·  Autoplay: ${isAutoplay ? "ON" : "OFF"}`
    : `-# Autoplay: ${isAutoplay ? "ON" : "OFF"}`;

  container.addSectionComponents(
    new SectionBuilder()
      .setThumbnailAccessory(
        new ThumbnailBuilder().setURL(
          current.artworkUrl ?? DefaultAlbumArtwork,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          [
            "## 📻 NOW PLAYING",
            titleLine,
            `By ${current.author}`,
            "",
            progress,
            `\`${formatDuration(pos)} / ${formatDuration(current.durationMs)}\``,
          ].join("\n"),
        ),
      ),
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `${statusLine}\n-# 🔊 ${stats.volume}%  ·  ${LOOP_LABELS[stats.loopMode]}  ·  ${stats.queueLength} up next  ·  Requested by ${formatRequester(current)}`,
    ),
  );
  if (current.source) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# Matched from ${current.source}`),
    );
  }
  container.addSeparatorComponents(
    new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small),
  );
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(false));
  for (const actionRow of buildNowPlayingControls(stats, isAutoplay)) {
    container.addActionRowComponents(actionRow);
  }
  container.addActionRowComponents(buildMoreActionsRow(current.author));

  return wrapContainer(container);
}

export function createTrackEnqueuedCard(
  track: AudioTrack,
  position: number,
  queueLength: number,
): AudioCardPayload {
  const container = new ContainerBuilder();
  container.addSectionComponents(
    new SectionBuilder()
      .setThumbnailAccessory(
        new ThumbnailBuilder().setURL(track.artworkUrl ?? DefaultAlbumArtwork),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          [
            "## ➕ Added to Queue",
            `**[${track.title}](${track.uri})**`,
            `by \`${track.author}\``,
            "",
            `**Position** \`#${position || 1}\` (Total \`${queueLength}\`) · **Duration** \`${formatDuration(track.durationMs)}\``,
            ...(track.source ? [`**Source** \`${track.source}\``] : []),
            `**Requested by** ${formatRequester(track)}`,
          ].join("\n"),
        ),
      ),
  );

  container.addActionRowComponents(
    row(
      createActionButton({
        customId: AudioCustomIds.PlayNow,
        label: "Play Now",
        emoji: "▶",
        style: ButtonStyle.Success,
      }),
      createActionButton({
        customId: AudioCustomIds.Remove,
        label: "Remove",
        emoji: "🗑",
        style: ButtonStyle.Danger,
      }),
    ),
  );

  return wrapContainer(container);
}

export function createPlaylistEnqueuedCard(
  tracks: AudioTrack[],
  startPosition: number,
  playlistName?: string,
): AudioCardPayload {
  const container = new ContainerBuilder();
  const firstTrack = tracks[0];
  const totalDuration = tracks.reduce((acc, t) => acc + t.durationMs, 0);
  const text = new TextDisplayBuilder().setContent(
    [
      "## 📑 Enqueued Playlist",
      playlistName ? `**${playlistName}**` : null,
      `Added **${tracks.length}** tracks to the queue`,
      "",
      `**Total Duration** \`${formatDuration(totalDuration)}\` · **Starting at** \`#${startPosition}\``,
    ]
      .filter((line): line is string => line !== null)
      .join("\n"),
  );

  if (firstTrack?.artworkUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .setThumbnailAccessory(
          new ThumbnailBuilder().setURL(firstTrack.artworkUrl),
        )
        .addTextDisplayComponents(text),
    );
  } else {
    container.addTextDisplayComponents(text);
  }

  return wrapContainer(container);
}

export function createQueueCard(
  stats: AudioQueueStats,
  page = 1,
  userId?: string,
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

  const trackList =
    currentTracks.length === 0
      ? stats.currentTrack
        ? ""
        : "Queue is empty. Use `/play <query>` to queue tracks."
      : currentTracks
          .map(
            (t, i) =>
              `\`${startIndex + i + 1}.\` [${t.title}](${t.uri}) - \`${formatDuration(t.durationMs)}\` (by ${formatRequester(t)})`,
          )
          .join("\n");

  const totalDuration = stats.tracks.reduce((acc, t) => acc + t.durationMs, 0);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## 📑 Server Music Queue\n${currentDesc}**Up Next:**\n${trackList}\n\nPage \`${currentPage}/${totalPages}\` · Tracks: \`${stats.queueLength}\` · Duration: \`${formatDuration(totalDuration)}\` · ${LOOP_LABELS[stats.loopMode]}`,
    ),
  );

  if (totalPages > 1) {
    const userSuffix = userId ? `:${userId}` : "";
    container.addActionRowComponents(
      row(
        createActionButton({
          customId: `${AudioCustomIds.QueuePrevPrefix}${currentPage - 1}${userSuffix}`,
          label: "◀ Previous",
          style: ButtonStyle.Secondary,
          disabled: currentPage <= 1,
        }),
        createActionButton({
          customId: `${AudioCustomIds.QueueNextPrefix}${currentPage + 1}${userSuffix}`,
          label: "Next ▶",
          style: ButtonStyle.Secondary,
          disabled: currentPage >= totalPages,
        }),
      ),
    );
  }

  return wrapContainer(container);
}

export function createLyricsCard(
  title: string,
  artist: string,
  lyrics: string,
  options?: { synced?: boolean; stopCustomId?: string },
): AudioCardPayload {
  const container = new ContainerBuilder();
  const maxLen = 3500;
  const body =
    lyrics.length > maxLen
      ? `${lyrics.slice(0, maxLen)}...\n\n*(lyrics truncated)*`
      : lyrics;

  const heading = options?.synced
    ? `## 📜 Synced Lyrics · ${title}`
    : `## 📜 Lyrics · ${title}`;

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `${heading}\nby \`${artist}\`\n\n${body}`,
    ),
  );

  if (options?.stopCustomId) {
    container.addActionRowComponents(
      row(
        createActionButton({
          customId: options.stopCustomId,
          label: "Stop",
          style: ButtonStyle.Danger,
        }),
      ),
    );
  }

  return wrapContainer(container);
}

export function createFilterSelectCard(): AudioCardPayload {
  const container = new ContainerBuilder();
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "## 🎛️ Audio Profiles & DSP\nSelect an audio profile to apply to playback.",
    ),
  );
  container.addActionRowComponents(
    row(
      createStringSelectMenu({
        customId: AudioCustomIds.FilterSelect,
        placeholder: "Choose an audio profile...",
        options: [
          {
            label: "Clear (Default)",
            value: "clear",
            description: "Reset all audio filters",
          },
          {
            label: "Bass Boost",
            value: "bassboostMedium",
            description: "Punchy low-end boost",
          },
          {
            label: "Nightcore",
            value: "nightcore",
            description: "Faster tempo and higher pitch",
          },
          {
            label: "Vaporwave",
            value: "vaporwave",
            description: "Slowed and pitched down",
          },
          {
            label: "8D Audio",
            value: "eightD",
            description: "Rotating spatial surround effect",
          },
          {
            label: "Karaoke",
            value: "karaoke",
            description: "Reduce center vocals",
          },
          { label: "Soft", value: "soft", description: "Warm, mellow highs" },
          {
            label: "Treble",
            value: "treble",
            description: "Crisp high frequencies",
          },
          { label: "Pop", value: "pop", description: "Balanced vocal clarity" },
          {
            label: "Rock",
            value: "rock",
            description: "Enhanced guitars and drums",
          },
        ],
      }),
    ),
  );
  return wrapContainer(container);
}

export function createBitratePromptCard(
  channelId: string,
  currentKbps: number,
  targetBitrate: number,
  targetKbps: number,
): AudioCardPayload {
  const container = new ContainerBuilder();
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `### 🎚️ Low Voice Channel Bitrate\n<#${channelId}> is currently capped at **${currentKbps} kbps**, which can make music sound compressed.\nWould you like to increase it to **${targetKbps} kbps**?`,
    ),
  );
  container.addActionRowComponents(
    row(
      createActionButton({
        customId: `${AudioCustomIds.BitrateBoostPrefix}${channelId}:${targetBitrate}`,
        label: `Boost to ${targetKbps} kbps`,
        style: ButtonStyle.Primary,
      }),
      createActionButton({
        customId: AudioCustomIds.BitrateDismiss,
        label: "Dismiss",
        style: ButtonStyle.Secondary,
      }),
    ),
  );
  return wrapContainer(container);
}
