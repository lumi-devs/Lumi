export { formatDuration, renderProgressBar } from "./format.js";
export { AudioManager } from "./manager.js";
export { AudioQueue } from "./queue.js";
export type {
  AudioControlAction,
  AudioControlPayload,
  AudioQueueOptions,
  AudioQueueStats,
  AudioTrack,
  LoopMode,
  PlaybackState,
} from "./types.js";
export { FilterPresets, type FilterPresetName, type AudioFilterPayload } from "./filters.js";
export {
  type AudioEngine,
  type AudioEnvConfig,
  isMusicEnabled,
  resolveAudioEnv,
} from "./env.js";
export {
  normalizeTitle,
  calculateTitleSimilarity,
  scaleLogarithmicVolume,
} from "./dsp.js";
