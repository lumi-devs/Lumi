import { logger } from "@lumi/observability";
import type Redis from "ioredis";

export interface InvalidationMessage {
  readonly keys: string[];
  readonly timestamp: number;
  readonly senderId?: string;
}

function isInvalidationMessage(value: unknown): value is InvalidationMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as {
    keys?: unknown;
    timestamp?: unknown;
    senderId?: unknown;
  };
  return (
    Array.isArray(candidate.keys) &&
    candidate.keys.every((key) => typeof key === "string") &&
    typeof candidate.timestamp === "number" &&
    (candidate.senderId === undefined || typeof candidate.senderId === "string")
  );
}

export class InvalidationBus {
  private readonly subscriber: Redis;
  private readonly publisher: Redis;
  private readonly listeners = new Set<(keys: string[]) => void>();
  private readonly channel = "lumi:invalidation";
  private readonly resyncListeners: Set<() => void> = new Set();
  private readonly senderId = crypto.randomUUID();
  private hasConnected = false;

  constructor(redis: Redis) {
    this.publisher = redis;
    this.subscriber = redis.duplicate();
    this.subscriber.on("error", (error: unknown) => {
      logger.error("invalidation subscriber error", { error });
    });
    this.setupSubscriber();
  }

  private setupSubscriber(): void {
    this.subscriber.on("ready", () => {
      if (this.hasConnected) this.signalResync();
      else this.hasConnected = true;
    });

    this.subscriber
      .subscribe(this.channel)
      .catch((error: unknown) =>
        logger.error("invalidation subscribe failed", { error }),
      );

    this.subscriber.on("message", (channel, message) => {
      if (channel !== this.channel) return;
      try {
        const parsed: unknown = JSON.parse(message);
        if (
          isInvalidationMessage(parsed) &&
          parsed.senderId !== this.senderId
        ) {
          this.handleInvalidation(parsed);
        }
      } catch (error) {
        logger.error("invalidation message parse failed", { error });
      }
    });
  }

  private signalResync(): void {
    for (const listener of this.resyncListeners) {
      try {
        listener();
      } catch (error) {
        logger.error("invalidation listener resync failed", { error });
      }
    }
  }

  private handleInvalidation(msg: InvalidationMessage): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(msg.keys);
      } catch (error) {
        logger.error("invalidation listener failed", { error });
      }
    }
  }

  subscribe(listener: (keys: string[]) => void): () => void {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  async invalidate(keys: string[]): Promise<void> {
    if (keys.length === 0) return;

    const message: InvalidationMessage = {
      keys,
      timestamp: Date.now(),
      senderId: this.senderId,
    };

    this.handleInvalidation(message);

    await this.publisher.publish(this.channel, JSON.stringify(message));
  }

  onResync(listener: () => void): () => void {
    this.resyncListeners.add(listener);
    return () => {
      this.resyncListeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    try {
      await this.subscriber.unsubscribe(this.channel);
    } finally {
      this.listeners.clear();
      this.resyncListeners.clear();
      await this.subscriber.quit();
    }
  }
}
