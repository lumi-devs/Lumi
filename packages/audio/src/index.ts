export {
  calculateTitleSimilarity,
  normalizeTitle,
  scaleLogarithmicVolume,
} from "./dsp.js";
export {
  type AudioEngine,
  type AudioEnvConfig,
  isMusicEnabled,
  resolveAudioEnv,
} from "./env.js";
export {
  type AudioFilterPayload,
  type FilterPresetName,
  FilterPresets,
} from "./filters.js";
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
