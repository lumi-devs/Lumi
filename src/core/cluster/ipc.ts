import { randomUUID } from "node:crypto";
import { logger } from "@lumi/observability";
import type { Redis } from "ioredis";

interface IpcRequestMessage {
  id: string;
  sourceClusterId: number;
  action: string;
  data?: unknown;
  timestamp: number;
}

interface IpcReplyMessage {
  id: string;
  clusterId: number;
  action: string;
  success: boolean;
  result?: unknown;
  error?: string;
}

export type IpcHandler = (
  data: unknown,
  sourceClusterId: number,
) => Promise<unknown> | unknown;

const RequestChannel = "lumi:cluster:ipc:requests";
const ReplyChannel = "lumi:cluster:ipc:replies";
const MaxPendingReplies = 1_024;

export class ClusterIpc {
  private readonly clusterId: number;
  private readonly publisher: Redis;
  private readonly subscriber: Redis;
  private readonly handlers = new Map<string, IpcHandler>();
  private readonly pendingFirstReplies = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      timer: NodeJS.Timeout;
    }
  >();

  constructor(clusterId: number, redis: Redis) {
    this.clusterId = clusterId;
    this.publisher = redis;
    this.subscriber = redis.duplicate();
  }

  async start(): Promise<void> {
    await this.subscriber.connect().catch(() => undefined);
    await this.subscriber.subscribe(RequestChannel, ReplyChannel);

    this.subscriber.on("message", (channel, rawMessage) => {
      try {
        if (channel === RequestChannel) {
          void this.handleIncomingRequest(JSON.parse(rawMessage) as IpcRequestMessage);
          return;
        }
        this.handleIncomingReply(JSON.parse(rawMessage) as IpcReplyMessage);
      } catch (error) {
        logger.error("Error processing IPC message", { error, channel });
      }
    });
  }

  registerHandler(action: string, handler: IpcHandler): () => void {
    this.handlers.set(action, handler);
    return () => {
      this.handlers.delete(action);
    };
  }

  /**
   * Asks every replica and resolves with the first non-null answer. Replicas own
   * explicit shard slices, so a guild is not addressable by replica index and
   * must be located by asking all of them.
   */
  async firstReply<T = unknown>(
    action: string,
    data?: unknown,
    timeoutMs = 2500,
  ): Promise<T | null> {
    const id = randomUUID();
    const { promise, resolve } = Promise.withResolvers<T | null>();
    const timer = setTimeout(() => {
      this.pendingFirstReplies.delete(id);
      resolve(null);
    }, timeoutMs);
    timer.unref();

    this.pendingFirstReplies.set(id, {
      resolve: resolve as (value: unknown) => void,
      timer,
    });
    this.evictPendingReplies();

    const settle = (result: unknown): void => {
      const pending = this.pendingFirstReplies.get(id);
      if (!pending) return;
      if (result === null || result === undefined) return;
      clearTimeout(pending.timer);
      this.pendingFirstReplies.delete(id);
      pending.resolve(result);
    };

    const localHandler = this.handlers.get(action);
    if (localHandler) {
      Promise.resolve(localHandler(data, this.clusterId))
        .then(settle)
        .catch(() => undefined);
    }

    this.publish({
      id,
      sourceClusterId: this.clusterId,
      action,
      data,
      timestamp: Date.now(),
    }).catch(() => {
      const pending = this.pendingFirstReplies.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingFirstReplies.delete(id);
      pending.resolve(null);
    });

    return promise;
  }

  private publish(message: IpcRequestMessage): Promise<number> {
    return this.publisher.publish(RequestChannel, JSON.stringify(message));
  }

  private async handleIncomingRequest(
    message: IpcRequestMessage,
  ): Promise<void> {
    if (message.sourceClusterId === this.clusterId) return;

    const handler = this.handlers.get(message.action);
    let success = false;
    let result: unknown;
    let error: string | undefined;

    if (!handler) {
      error = `No handler registered for action "${message.action}" on Cluster ${this.clusterId}`;
    } else {
      try {
        result = await handler(message.data, message.sourceClusterId);
        success = true;
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
    }

    await this.publisher.publish(
      ReplyChannel,
      JSON.stringify({
        id: message.id,
        clusterId: this.clusterId,
        action: message.action,
        success,
        result,
        error,
      } satisfies IpcReplyMessage),
    );
  }

  private handleIncomingReply(reply: IpcReplyMessage): void {    if (!reply.success) return;
    if (reply.result === null || reply.result === undefined) return;
    const pending = this.pendingFirstReplies.get(reply.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingFirstReplies.delete(reply.id);
    pending.resolve(reply.result);
  }

  private evictPendingReplies(): void {
    while (this.pendingFirstReplies.size > MaxPendingReplies) {
      const oldestId = this.pendingFirstReplies.keys().next().value;
      if (oldestId === undefined) return;
      const pending = this.pendingFirstReplies.get(oldestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingFirstReplies.delete(oldestId);
      pending.resolve(null);
    }
  }

  async close(): Promise<void> {
    for (const pending of this.pendingFirstReplies.values()) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pendingFirstReplies.clear();

    await this.subscriber
      .unsubscribe(RequestChannel, ReplyChannel)
      .catch(() => undefined);
    await this.subscriber.quit().catch(() => undefined);
  }
}
