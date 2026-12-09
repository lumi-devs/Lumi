export type LoopMode = "off" | "track" | "queue";

export type PlaybackState = "idle" | "playing" | "paused";

export interface AudioTrack {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly durationMs: number;
  readonly uri: string;
  readonly artworkUrl?: string;
  /** Provider the track was matched from when a link needed a metadata fallback. */
  readonly source?: string;
  readonly requesterId: string;
  readonly requesterTag: string;
}

export interface AudioQueueOptions {
  readonly maxQueueLength?: number;
  readonly defaultVolume?: number;
}

export interface AudioQueueStats {
  readonly guildId: string;
  readonly state: PlaybackState;
  readonly currentTrack: AudioTrack | null;
  readonly positionMs: number;
  readonly volume: number;
  readonly loopMode: LoopMode;
  readonly queueLength: number;
  readonly totalDurationMs: number;
  readonly tracks: readonly AudioTrack[];
}

export type AudioControlAction =
  | "play"
  | "pause"
  | "resume"
  | "skip"
  | "stop"
  | "shuffle"
  | "clear"
  | "volume"
  | "loop";

export interface AudioControlPayload {
  readonly action: AudioControlAction;
  readonly volume?: number;
  readonly loopMode?: LoopMode;
  readonly track?: AudioTrack;
}
