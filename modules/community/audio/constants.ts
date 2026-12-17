export const AudioModuleName = "audio";

export const AudioControlPermitNode = "audio.control";

export const AudioCustomIds = {
  PlayPause: "audio:play_pause",
  Skip: "audio:skip",
  Previous: "audio:previous",
  Stop: "audio:stop",
  VolumeDown: "audio:volume_down",
  VolumeUp: "audio:volume_up",
  SeekBack: "audio:seek_back",
  SeekForward: "audio:seek_forward",
  Loop: "audio:loop",
  Shuffle: "audio:shuffle",
  AudioFilters: "audio:filters",
  FilterSelect: "audio:filter_select",
  Save: "audio:save",
  PlayNow: "audio:play_now",
  Remove: "audio:remove",
  Similar: "audio:similar_songs",
  Autoplay: "audio:autoplay",
  More: "audio:more",
  BitrateBoostPrefix: "audio:boost_bitrate:",
  BitrateDismiss: "audio:dismiss_bitrate",
  QueuePrevPrefix: "audio:queue_prev_",
  QueueNextPrefix: "audio:queue_next_",
  LyricsStopPrefix: "audio:lyrics:stop:",
} as const;

export const DefaultAlbumArtwork =
  "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&auto=format&fit=crop&q=80";
