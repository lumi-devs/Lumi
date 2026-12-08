import {
  type CardAccent,
  type CardReply,
  type CardRow,
  createActionButton,
  createStringSelectMenu,
  formatPageFooter,
  makeCard,
  makeEmptyCard,
  makeInfoCard,
  makeSuccessCard,
  makeWarningCard,
  row,
} from "@lumi/ui";
import { ButtonStyle } from "discord.js";
import { AudioCustomIds, DefaultAlbumArtwork } from "./constants.js";
import { formatDuration } from "./lib/format.js";
import type { AudioQueueStats, AudioTrack } from "./lib/types.js";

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

function trackLink(track: AudioTrack): string {
  return track.uri ? `[${track.title}](${track.uri})` : track.title;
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

  return row(
    createActionButton({
      customId: AudioCustomIds.PlayPause,
      emoji: "⏯️",
      style: isPaused ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    createActionButton({
      customId: AudioCustomIds.Skip,
      emoji: "⏭️",
      style: ButtonStyle.Secondary,
      disabled: stats.queueLength === 0 && stats.loopMode === "off",
    }),
    createActionButton({
      customId: AudioCustomIds.Autoplay,
      emoji: "♾️",
      style: isAutoplay ? ButtonStyle.Success : ButtonStyle.Secondary,
    }),
    createActionButton({
      customId: AudioCustomIds.Stop,
      emoji: "⏹️",
      style: ButtonStyle.Danger,
    }),
  );
}

function buildMoreActionsRow(author: string) {
  return row(
    createStringSelectMenu({
      customId: AudioCustomIds.More,
      placeholder: "More actions...",
      options: [
        {
          label: "Loop mode",
          value: "loop",
          emoji: "🔁",
          description: "Cycle loop mode (Off / Track / Queue)",
        },
        {
          label: "Shuffle queue",
          value: "shuffle",
          emoji: "🔀",
          description: "Randomize upcoming tracks",
        },
        {
          label: "Recommended mix",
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
          label: "Save track",
          value: "save",
          emoji: "💾",
          description: "Add to your favorites",
        },
        {
          label: "View lyrics",
          value: "lyrics",
          emoji: "📝",
          description: "Show lyrics for this track",
        },
        {
          label: "Audio profiles / DSP",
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
): CardReply {
  const current = stats.currentTrack;

  if (!current) {
    return makeEmptyCard(
      "📻 Music player",
      "Nothing is playing.",
      "Queue a track with `/play`.",
    );
  }

  const isPaused = stats.state === "paused";
  const accent: CardAccent = isPaused ? "warning" : "success";
  const pos = Math.max(0, Math.min(stats.positionMs, current.durationMs));
  const progress = createProgressBar(pos, current.durationMs);
  const rows: (string | CardRow)[] = [
    `${progress}\n\`${formatDuration(pos)} / ${formatDuration(current.durationMs)}\``,
    { label: "Volume", value: `${stats.volume}%` },
    {
      label: "Queue",
      value: `${stats.queueLength} up next · ${LOOP_LABELS[stats.loopMode]}`,
    },
    { label: "Requested by", value: formatRequester(current) },
  ];

  return makeCard(accent, "📻 Now playing", [{ rows }], {
    subtitle: `${trackLink(current)} · ${current.author}`,
    thumbnailUrl: current.artworkUrl ?? DefaultAlbumArtwork,
    footer: `${isPaused ? "Paused" : "Playing"} · Autoplay ${isAutoplay ? "on" : "off"}`,
    actionRows: [
      buildNowPlayingControls(stats, isAutoplay),
      buildMoreActionsRow(current.author),
    ],
    separatorAboveActionRows: true,
  });
}

export function createTrackEnqueuedCard(
  track: AudioTrack,
  position: number,
  queueLength: number,
): CardReply {
  return makeSuccessCard(
    "➕ Added to queue",
    [
      {
        rows: [
          {
            label: "Position",
            value: `#${position || 1} of ${queueLength}`,
          },
          { label: "Duration", value: formatDuration(track.durationMs) },
          { label: "Requested by", value: formatRequester(track) },
        ],
      },
    ],
    {
      subtitle: `${trackLink(track)} · ${track.author}`,
      thumbnailUrl: track.artworkUrl ?? DefaultAlbumArtwork,
      actionRows: [
        row(
          createActionButton({
            customId: AudioCustomIds.PlayNow,
            label: "Play now",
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
      ],
      separatorAboveActionRows: true,
    },
  );
}

export function createPlaylistEnqueuedCard(
  tracks: AudioTrack[],
  queueLength: number,
): CardReply {
  const firstTrack = tracks[0];
  const totalDuration = tracks.reduce((acc, t) => acc + t.durationMs, 0);

  return makeSuccessCard(
    "📑 Playlist queued",
    [
      {
        rows: [
          { label: "Tracks", value: String(tracks.length) },
          { label: "Total duration", value: formatDuration(totalDuration) },
          {
            label: "Starts at",
            value: `#${queueLength - tracks.length + 1}`,
          },
        ],
      },
    ],
    {
      subtitle: firstTrack
        ? `${trackLink(firstTrack)} · ${firstTrack.author}`
        : "Playlist",
      thumbnailUrl: firstTrack?.artworkUrl ?? DefaultAlbumArtwork,
    },
  );
}

export function createQueueCard(
  stats: AudioQueueStats,
  page = 1,
): CardReply {
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(stats.queueLength / pageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const startIndex = (currentPage - 1) * pageSize;
  const currentTracks = stats.tracks.slice(startIndex, startIndex + pageSize);
  const totalDuration = stats.tracks.reduce((acc, t) => acc + t.durationMs, 0);

  const currentLine = stats.currentTrack
    ? `**Now playing** — ${trackLink(stats.currentTrack)} · \`${formatDuration(stats.currentTrack.durationMs)}\``
    : "Nothing is playing.";
  const trackList =
    currentTracks.length === 0
      ? stats.currentTrack
        ? ""
        : "No tracks are queued. Use `/play` to add one."
      : currentTracks
          .map(
            (t, i) =>
              `\`${startIndex + i + 1}.\` ${trackLink(t)} · \`${formatDuration(t.durationMs)}\` · ${formatRequester(t)}`,
          )
          .join("\n");

  return makeCard("info", "📑 Queue", [currentLine, trackList], {
    subtitle: "Server music queue",
    footer: `${formatPageFooter(currentPage - 1, totalPages, stats.queueLength)} · ${formatDuration(totalDuration)}`,
    actionRows:
      totalPages > 1
        ? [
            row(
              createActionButton({
                customId: `audio:queue_prev_${currentPage - 1}`,
                label: "◀ Previous",
                style: ButtonStyle.Secondary,
                disabled: currentPage <= 1,
              }),
              createActionButton({
                customId: `audio:queue_next_${currentPage + 1}`,
                label: "Next ▶",
                style: ButtonStyle.Secondary,
                disabled: currentPage >= totalPages,
              }),
            ),
          ]
        : [],
    separatorAboveActionRows: true,
  });
}

export function createLyricsCard(
  title: string,
  artist: string,
  lyrics: string,
): CardReply {
  const maxLen = 3500;
  const body =
    lyrics.length > maxLen
      ? `${lyrics.slice(0, maxLen)}...\n\n*(lyrics truncated)*`
      : lyrics;

  return makeInfoCard("📜 Lyrics", [body], {
    subtitle: `${title} · ${artist}`,
  });
}

export function createFilterSelectCard(): CardReply {
  return makeInfoCard(
    "🎛️ Audio profiles",
    "Choose a profile to apply to playback.",
    {
      actionRows: [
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
                label: "Bass boost",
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
              {
                label: "Soft",
                value: "soft",
                description: "Warm, mellow highs",
              },
              {
                label: "Treble",
                value: "treble",
                description: "Crisp high frequencies",
              },
              {
                label: "Pop",
                value: "pop",
                description: "Balanced vocal clarity",
              },
              {
                label: "Rock",
                value: "rock",
                description: "Enhanced guitars and drums",
              },
            ],
          }),
        ),
      ],
      separatorAboveActionRows: true,
    },
  );
}

export function createBitratePromptCard(
  channelId: string,
  currentKbps: number,
  targetBitrate: number,
  targetKbps: number,
): CardReply {
  return makeWarningCard(
    "🎚️ Low channel bitrate",
    [
      {
        rows: [
          { label: "Channel", value: `<#${channelId}>` },
          { label: "Current cap", value: `${currentKbps} kbps` },
          { label: "Suggested", value: `${targetKbps} kbps` },
          "Music can sound compressed under this cap.",
        ],
      },
    ],
    {
      actionRows: [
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
      ],
      separatorAboveActionRows: true,
    },
  );
}
