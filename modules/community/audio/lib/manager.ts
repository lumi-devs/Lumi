import { AudioQueue } from "./queue.js";
import type { AudioQueueOptions, AudioQueueStats } from "./types.js";

export class AudioManager {
  private readonly queues = new Map<string, AudioQueue>();
  private readonly defaultOptions?: AudioQueueOptions;

  constructor(defaultOptions?: AudioQueueOptions) {
    this.defaultOptions = defaultOptions;
  }

  getQueue(guildId: string): AudioQueue | undefined {
    return this.queues.get(guildId);
  }

  getOrCreateQueue(guildId: string, options?: AudioQueueOptions): AudioQueue {
    let queue = this.queues.get(guildId);
    if (!queue) {
      queue = new AudioQueue(guildId, {
        ...this.defaultOptions,
        ...options,
      });
      this.queues.set(guildId, queue);
    }
    return queue;
  }

  hasQueue(guildId: string): boolean {
    return this.queues.has(guildId);
  }

  deleteQueue(guildId: string): boolean {
    const queue = this.queues.get(guildId);
    if (queue) {
      queue.stop();
      this.queues.delete(guildId);
      return true;
    }
    return false;
  }

  getAllStats(): Record<string, AudioQueueStats> {
    const result: Record<string, AudioQueueStats> = {};
    for (const [guildId, queue] of this.queues) {
      result[guildId] = queue.getStats();
    }
    return result;
  }

  clear(): void {
    for (const queue of this.queues.values()) {
      queue.stop();
    }
    this.queues.clear();
  }
}
