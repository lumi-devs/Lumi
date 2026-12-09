export type LoopMode = "off" | "track" | "queue";

export type PlaybackState = "idle" | "playing" | "paused";

export interface AudioTrack {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly durationMs: number;
  readonly uri: string;
  readonly artworkUrl?: string;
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
