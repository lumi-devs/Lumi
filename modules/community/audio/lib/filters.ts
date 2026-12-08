export interface EqualizerBand {
  band: number;
  gain: number;
}

export interface TimescaleFilter {
  speed?: number;
  pitch?: number;
  rate?: number;
}

export interface RotationFilter {
  rotationHz?: number;
}

export interface TremoloFilter {
  frequency?: number;
  depth?: number;
}

export interface VibratoFilter {
  frequency?: number;
  depth?: number;
}

export interface KaraokeFilter {
  level?: number;
  monoLevel?: number;
  filterBand?: number;
  filterWidth?: number;
}

export interface AudioFilterPayload {
  volume?: number;
  equalizer?: EqualizerBand[];
  timescale?: TimescaleFilter;
  rotation?: RotationFilter;
  tremolo?: TremoloFilter;
  vibrato?: VibratoFilter;
  karaoke?: KaraokeFilter;
}

export const FilterPresets = {
  clear: {
    equalizer: Array.from({ length: 15 }, (_, i) => ({ band: i, gain: 0 })),
    timescale: { speed: 1.0, pitch: 1.0, rate: 1.0 },
    rotation: { rotationHz: 0 },
    tremolo: { frequency: 0, depth: 0 },
    vibrato: { frequency: 0, depth: 0 },
    karaoke: { level: 0, monoLevel: 0, filterBand: 220, filterWidth: 100 },
  } as AudioFilterPayload,

  bassboostLow: {
    equalizer: [
      { band: 0, gain: 0.08 },
      { band: 1, gain: 0.09 },
      { band: 2, gain: 0.09 },
      { band: 3, gain: 0.05 },
      { band: 4, gain: -0.06 },
      { band: 5, gain: 0.02 },
      { band: 6, gain: -0.05 },
      { band: 7, gain: 0.03 },
      { band: 8, gain: 0.04 },
      { band: 9, gain: 0.05 },
      { band: 10, gain: 0.07 },
      { band: 11, gain: -0.08 },
      { band: 12, gain: 0.07 },
      { band: 13, gain: -0.06 },
      { band: 14, gain: -0.09 },
    ],
  } as AudioFilterPayload,

  bassboostMedium: {
    equalizer: [
      { band: 0, gain: 0.12 },
      { band: 1, gain: 0.13 },
      { band: 2, gain: 0.13 },
      { band: 3, gain: 0.08 },
      { band: 4, gain: -0.09 },
      { band: 5, gain: 0.03 },
      { band: 6, gain: -0.08 },
      { band: 7, gain: 0.04 },
      { band: 8, gain: 0.07 },
      { band: 9, gain: 0.08 },
      { band: 10, gain: 0.1 },
      { band: 11, gain: -0.11 },
      { band: 12, gain: 0.1 },
      { band: 13, gain: -0.09 },
      { band: 14, gain: -0.14 },
    ],
  } as AudioFilterPayload,

  bassboostHigh: {
    equalizer: [
      { band: 0, gain: 0.18 },
      { band: 1, gain: 0.2 },
      { band: 2, gain: 0.2 },
      { band: 3, gain: 0.12 },
      { band: 4, gain: -0.15 },
      { band: 5, gain: 0.05 },
      { band: 6, gain: -0.12 },
      { band: 7, gain: 0.06 },
      { band: 8, gain: 0.1 },
      { band: 9, gain: 0.12 },
      { band: 10, gain: 0.15 },
      { band: 11, gain: -0.18 },
      { band: 12, gain: 0.15 },
      { band: 13, gain: -0.14 },
      { band: 14, gain: -0.22 },
    ],
  } as AudioFilterPayload,

  nightcore: {
    timescale: {
      speed: 1.25,
      pitch: 1.25,
      rate: 1.0,
    },
  } as AudioFilterPayload,

  vaporwave: {
    timescale: {
      speed: 0.85,
      pitch: 0.8,
      rate: 1.0,
    },
  } as AudioFilterPayload,

  eightD: {
    rotation: {
      rotationHz: 0.2,
    },
  } as AudioFilterPayload,

  tremolo: {
    tremolo: {
      frequency: 4.0,
      depth: 0.75,
    },
  } as AudioFilterPayload,

  vibrato: {
    vibrato: {
      frequency: 4.0,
      depth: 0.75,
    },
  } as AudioFilterPayload,

  karaoke: {
    karaoke: {
      level: 1.0,
      monoLevel: 1.0,
      filterBand: 220.0,
      filterWidth: 100.0,
    },
  } as AudioFilterPayload,

  pop: {
    equalizer: [
      { band: 0, gain: -0.02 },
      { band: 1, gain: -0.01 },
      { band: 2, gain: 0.08 },
      { band: 3, gain: 0.15 },
      { band: 4, gain: 0.15 },
      { band: 5, gain: 0.1 },
      { band: 6, gain: -0.03 },
      { band: 7, gain: -0.05 },
      { band: 8, gain: -0.05 },
      { band: 9, gain: -0.03 },
      { band: 10, gain: 0.02 },
      { band: 11, gain: 0.04 },
      { band: 12, gain: 0.08 },
      { band: 13, gain: 0.1 },
      { band: 14, gain: 0.12 },
    ],
  } as AudioFilterPayload,

  soft: {
    equalizer: [
      { band: 0, gain: 0.0 },
      { band: 1, gain: 0.02 },
      { band: 2, gain: 0.04 },
      { band: 3, gain: 0.05 },
      { band: 4, gain: 0.06 },
      { band: 5, gain: 0.04 },
      { band: 6, gain: 0.0 },
      { band: 7, gain: -0.04 },
      { band: 8, gain: -0.08 },
      { band: 9, gain: -0.12 },
      { band: 10, gain: -0.15 },
      { band: 11, gain: -0.18 },
      { band: 12, gain: -0.2 },
      { band: 13, gain: -0.22 },
      { band: 14, gain: -0.25 },
    ],
  } as AudioFilterPayload,

  treble: {
    equalizer: [
      { band: 0, gain: -0.2 },
      { band: 1, gain: -0.18 },
      { band: 2, gain: -0.15 },
      { band: 3, gain: -0.1 },
      { band: 4, gain: -0.05 },
      { band: 5, gain: 0.0 },
      { band: 6, gain: 0.05 },
      { band: 7, gain: 0.1 },
      { band: 8, gain: 0.15 },
      { band: 9, gain: 0.2 },
      { band: 10, gain: 0.25 },
      { band: 11, gain: 0.3 },
      { band: 12, gain: 0.35 },
      { band: 13, gain: 0.38 },
      { band: 14, gain: 0.4 },
    ],
  } as AudioFilterPayload,

  rock: {
    equalizer: [
      { band: 0, gain: 0.18 },
      { band: 1, gain: 0.15 },
      { band: 2, gain: 0.1 },
      { band: 3, gain: 0.05 },
      { band: 4, gain: -0.05 },
      { band: 5, gain: -0.08 },
      { band: 6, gain: -0.05 },
      { band: 7, gain: 0.02 },
      { band: 8, gain: 0.08 },
      { band: 9, gain: 0.12 },
      { band: 10, gain: 0.15 },
      { band: 11, gain: 0.18 },
      { band: 12, gain: 0.18 },
      { band: 13, gain: 0.14 },
      { band: 14, gain: 0.1 },
    ],
  } as AudioFilterPayload,
} as const;

export type FilterPresetName = keyof typeof FilterPresets;
