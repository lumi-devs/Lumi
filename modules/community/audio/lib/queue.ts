import { clamp } from "@lumi/module-kit";
import type {
  AudioQueueOptions,
  AudioQueueStats,
  AudioTrack,
  LoopMode,
  PlaybackState,
} from "./types.js";

const DefaultMaxQueueLength = 250;
const MaxHistoryLength = 25;

/**
 * Fixed-size ring buffer for memory-efficient history tracking.
 * Avoids array allocations from push/shift operations.
 */
class RingBuffer<T> {
  private readonly buffer: (T | undefined)[];
  private head = 0;
  private tail = 0;
  private size = 0;

  constructor(private readonly capacity: number) {
    this.buffer = new Array(capacity);
  }

  push(value: T): void {
    this.buffer[this.tail] = value;
    this.tail = (this.tail + 1) % this.capacity;
    if (this.size < this.capacity) {
      this.size++;
    } else {
      this.head = (this.head + 1) % this.capacity;
    }
  }

  pop(): T | undefined {
    if (this.size === 0) return undefined;
    this.tail = (this.tail - 1 + this.capacity) % this.capacity;
    const value = this.buffer[this.tail];
    this.buffer[this.tail] = undefined;
    this.size--;
    return value;
  }

  toArray(): T[] {
    if (this.size === 0) return [];
    const result = new Array(this.size);
    for (let i = 0; i < this.size; i++) {
      result[i] = this.buffer[(this.head + i) % this.capacity]!;
    }
    return result;
  }

  get length(): number {
    return this.size;
  }

  clear(): void {
    for (let i = 0; i < this.size; i++) {
      this.buffer[(this.head + i) % this.capacity] = undefined;
    }
    this.head = 0;
    this.tail = 0;
    this.size = 0;
  }
}

export class AudioQueue {
  readonly guildId: string;
  private readonly maxQueueLength: number;
  private current: AudioTrack | null = null;
  private queue: AudioTrack[] = [];
  private history: RingBuffer<AudioTrack>;
  private playbackState: PlaybackState = "idle";
  private vol = 100;
  private loop: LoopMode = "off";
  private posMs = 0;

  constructor(guildId: string, options?: AudioQueueOptions) {
    this.guildId = guildId;
    this.maxQueueLength = Math.max(
      1,
      options?.maxQueueLength ?? DefaultMaxQueueLength,
    );
    this.history = new RingBuffer<AudioTrack>(MaxHistoryLength);
    if (options?.defaultVolume !== undefined) {
      this.vol = clamp(options.defaultVolume, 0, 100);
    }
  }

  get state(): PlaybackState {
    return this.playbackState;
  }

  get currentTrack(): AudioTrack | null {
    return this.current;
  }

  get volume(): number {
    return this.vol;
  }

  get loopMode(): LoopMode {
    return this.loop;
  }

  get positionMs(): number {
    return this.posMs;
  }

  get tracks(): readonly AudioTrack[] {
    return this.queue;
  }

  get totalDurationMs(): number {
    let total = this.current ? this.current.durationMs : 0;
    for (const track of this.queue) {
      total += track.durationMs;
    }
    return total;
  }

  setPosition(ms: number): void {
    this.posMs = Math.max(0, ms);
  }

  setVolume(volume: number): number {
    this.vol = Math.round(clamp(volume, 0, 100));
    return this.vol;
  }

  setLoopMode(mode: LoopMode): LoopMode {
    this.loop = mode;
    return this.loop;
  }

  enqueue(item: AudioTrack | readonly AudioTrack[]): number {
    const items = Array.isArray(item) ? item : [item];
    let added = 0;
    for (const track of items) {
      if (this.queue.length >= this.maxQueueLength) break;
      this.queue.push(track);
      added++;
    }
    if (this.playbackState === "idle" && this.current === null && added > 0) {
      this.next();
    }
    return added;
  }

  next(ignoreLoop = false): AudioTrack | null {
    if (this.current) {
      if (!ignoreLoop && this.loop === "track") {
        this.posMs = 0;
        this.playbackState = "playing";
        return this.current;
      }
      if (!ignoreLoop && this.loop === "queue") {
        this.queue.push(this.current);
      } else {
        this.history.push(this.current);
      }
    }

    const nextTrack = this.queue.shift() ?? null;
    this.current = nextTrack;
    this.posMs = 0;

    if (nextTrack) {
      this.playbackState = "playing";
    } else {
      this.playbackState = "idle";
    }

    return this.current;
  }

  /** Rehydrates an exact current track plus its upcoming queue without advancing. */
  restore(current: AudioTrack, tracks: readonly AudioTrack[]): void {
    this.current = current;
    this.queue = tracks.slice(0, this.maxQueueLength);
    this.history.clear();
    this.posMs = 0;
    this.playbackState = "playing";
  }

  previous(): AudioTrack | null {
    const prev = this.history.pop() ?? null;
    if (!prev) return null;

    if (this.current) {
      this.queue.unshift(this.current);
    }
    this.current = prev;
    this.posMs = 0;
    this.playbackState = "playing";
    return this.current;
  }

  skip(count = 1): AudioTrack | null {
    const skipCount = Math.max(1, Math.floor(count));
    if (skipCount > 1) {
      const discard = Math.min(skipCount - 1, this.queue.length);
      if (discard > 0) this.queue.splice(0, discard);
    }
    return this.next();
  }

  skipto(position: number): AudioTrack | null {
    if (position < 1 || position > this.queue.length) return null;
    const toRemove = position - 1;
    if (toRemove > 0) this.queue.splice(0, toRemove);
    return this.next();
  }

  move(fromIndex: number, toIndex: number): boolean {
    if (
      fromIndex < 0 ||
      fromIndex >= this.queue.length ||
      toIndex < 0 ||
      toIndex >= this.queue.length ||
      fromIndex === toIndex
    ) {
      return false;
    }
    const track = this.queue[fromIndex];
    if (!track) return false;

    if (fromIndex < toIndex) {
      for (let i = fromIndex; i < toIndex; i++) {
        this.queue[i] = this.queue[i + 1]!;
      }
    } else {
      for (let i = fromIndex; i > toIndex; i--) {
        this.queue[i] = this.queue[i - 1]!;
      }
    }
    this.queue[toIndex] = track;
    return true;
  }

  pause(): boolean {
    if (this.playbackState === "playing") {
      this.playbackState = "paused";
      return true;
    }
    return false;
  }

  resume(): boolean {
    if (this.playbackState === "paused") {
      this.playbackState = "playing";
      return true;
    }
    return false;
  }

  stop(): void {
    this.queue.length = 0;
    this.current = null;
    this.posMs = 0;
    this.playbackState = "idle";
    this.history.clear();
  }

  shuffle(): void {
    for (let i = this.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const temp = this.queue[i]!;
      this.queue[i] = this.queue[j]!;
      this.queue[j] = temp;
    }
  }

  remove(index: number): AudioTrack | null;
  remove(indices: number[]): AudioTrack[];
  remove(indexOrIndices: number | number[]): AudioTrack | AudioTrack[] | null {
    if (Array.isArray(indexOrIndices)) {
      const indexSet = new Set(indexOrIndices);
      const removed: AudioTrack[] = [];
      let writeIndex = 0;

      for (let i = 0; i < this.queue.length; i++) {
        const track = this.queue[i]!;
        if (indexSet.has(i)) {
          removed.push(track);
        } else {
          this.queue[writeIndex++] = track;
        }
      }
      this.queue.length = writeIndex;
      return removed;
    }

    if (indexOrIndices < 0 || indexOrIndices >= this.queue.length) return null;
    const removed = this.queue[indexOrIndices]!;
    for (let i = indexOrIndices; i < this.queue.length - 1; i++) {
      this.queue[i] = this.queue[i + 1]!;
    }
    this.queue.length--;
    return removed;
  }

  clear(): void {
    this.queue.length = 0;
  }

  getStats(): AudioQueueStats {
    return {
      guildId: this.guildId,
      state: this.playbackState,
      currentTrack: this.current,
      positionMs: this.posMs,
      volume: this.vol,
      loopMode: this.loop,
      queueLength: this.queue.length,
      totalDurationMs: this.totalDurationMs,
      tracks: this.queue.slice(),
    };
  }
}
