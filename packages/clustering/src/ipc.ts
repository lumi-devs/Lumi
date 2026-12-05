import { randomUUID } from "node:crypto";
import { logger } from "@lumi/foundation";
import type { Redis } from "ioredis";
import { getClusterForGuild } from "./shards.js";

export interface IpcRequestMessage {
  id: string;
  sourceClusterId: number;
  targetClusterId?: number; // undefined = broadcast to all
  action: string;
  data?: unknown;
  timestamp: number;
}

export interface IpcReplyMessage {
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

export class ClusterIpc {
  private readonly clusterId: number;
  private readonly publisher: Redis;
  private readonly subscriber: Redis;
  private readonly handlers = new Map<string, IpcHandler>();
  private readonly pendingRequests = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (reason: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly pendingBroadcasts = new Map<
    string,
    {
      replies: Array<{ clusterId: number; result: unknown }>;
      completedCount: number;
      expectedCount: number;
      resolve: (replies: Array<{ clusterId: number; result: unknown }>) => void;
      timer: NodeJS.Timeout;
    }
  >();

  private readonly requestChannel = "lumi:cluster:ipc:requests";
  private readonly replyChannel = "lumi:cluster:ipc:replies";

  constructor(clusterId: number, redis: Redis) {
    this.clusterId = clusterId;
    this.publisher = redis;
    this.subscriber = redis.duplicate();
  }

  /**
   * Initializes Redis subscriber for IPC messages.
   */
  async start(): Promise<void> {
    await this.subscriber.connect().catch(() => {});
    await this.subscriber.subscribe(this.requestChannel, this.replyChannel);

    this.subscriber.on("message", (channel, rawMessage) => {
      try {
        if (channel === this.requestChannel) {
          const message = JSON.parse(rawMessage) as IpcRequestMessage;
          void this.handleIncomingRequest(message);
        } else if (channel === this.replyChannel) {
          const reply = JSON.parse(rawMessage) as IpcReplyMessage;
          this.handleIncomingReply(reply);
        }
      } catch (error) {
        logger.error("Error processing IPC message", { error, channel });
      }
    });
  }

  /**
   * Registers a handler for a specific IPC action.
   */
  registerHandler(action: string, handler: IpcHandler): () => void {
    this.handlers.set(action, handler);
    return () => {
      this.handlers.delete(action);
    };
  }

  /**
   * Sends a request to a specific cluster and awaits the reply.
   */
  async request<T = unknown>(
    targetClusterId: number,
    action: string,
    data?: unknown,
    timeoutMs = 5000,
  ): Promise<T> {
    // If target is the local cluster, invoke handler locally
    if (targetClusterId === this.clusterId) {
      const handler = this.handlers.get(action);
      if (!handler) {
        throw new Error(
          `No local handler registered for IPC action: ${action}`,
        );
      }
      return (await handler(data, this.clusterId)) as T;
    }

    const id = randomUUID();
    const payload: IpcRequestMessage = {
      id,
      sourceClusterId: this.clusterId,
      targetClusterId,
      action,
      data,
      timestamp: Date.now(),
    };

    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const timer = setTimeout(() => {
      this.pendingRequests.delete(id);
      reject(
        new Error(
          `IPC request timed out after ${timeoutMs}ms (action: ${action}, target: Cluster ${targetClusterId})`,
        ),
      );
    }, timeoutMs);
    timer.unref();

    this.pendingRequests.set(id, {
      resolve: resolve as (val: unknown) => void,
      reject,
      timer,
    });

    void this.publisher
      .publish(this.requestChannel, JSON.stringify(payload))
      .catch((err) => {
        const pending = this.pendingRequests.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pendingRequests.delete(id);
        pending.reject(err instanceof Error ? err : new Error(String(err)));
      });
    return promise;
  }

  /**
   * Sends a request directly to the cluster that owns the specified guild.
   */
  async requestGuild<T = unknown>(
    guildId: string,
    totalShards: number,
    shardsPerCluster: number,
    action: string,
    data?: unknown,
    timeoutMs = 5000,
  ): Promise<T> {
    const targetClusterId = getClusterForGuild(
      guildId,
      totalShards,
      shardsPerCluster,
    );
    return this.request<T>(
      targetClusterId,
      action,
      { guildId, ...(typeof data === "object" ? data : {}) },
      timeoutMs,
    );
  }

  /**
   * Broadcasts an action to all clusters and collects responses until timeout or expected count.
   */
  async broadcast<T = unknown>(
    action: string,
    data?: unknown,
    expectedClusters = 1,
    timeoutMs = 5000,
  ): Promise<Array<{ clusterId: number; result: T }>> {
    const id = randomUUID();
    const payload: IpcRequestMessage = {
      id,
      sourceClusterId: this.clusterId,
      action,
      data,
      timestamp: Date.now(),
    };

    const { promise, resolve } =
      Promise.withResolvers<Array<{ clusterId: number; result: T }>>();
    const replies: Array<{ clusterId: number; result: T }> = [];

    const timer = setTimeout(() => {
      this.pendingBroadcasts.delete(id);
      resolve(replies);
    }, timeoutMs);
    timer.unref();

    const entry = {
      replies: replies as Array<{ clusterId: number; result: unknown }>,
      completedCount: 0,
      expectedCount: expectedClusters,
      resolve: resolve as (
        reps: Array<{ clusterId: number; result: unknown }>,
      ) => void,
      timer,
    };
    this.pendingBroadcasts.set(id, entry);

    // Handle locally as well
    const localHandler = this.handlers.get(action);
    if (localHandler) {
      Promise.resolve(localHandler(data, this.clusterId))
        .then((result) => {
          replies.push({ clusterId: this.clusterId, result: result as T });
        })
        .catch(() => {})
        .finally(() => {
          entry.completedCount++;
          if (entry.completedCount >= expectedClusters) {
            clearTimeout(timer);
            this.pendingBroadcasts.delete(id);
            resolve(replies);
          }
        });
    } else {
      entry.completedCount++;
      if (entry.completedCount >= expectedClusters) {
        clearTimeout(timer);
        this.pendingBroadcasts.delete(id);
        resolve(replies);
      }
    }

    void this.publisher
      .publish(this.requestChannel, JSON.stringify(payload))
      .catch(() => {
        clearTimeout(timer);
        this.pendingBroadcasts.delete(id);
        resolve(replies);
      });
    return promise;
  }

  private async handleIncomingRequest(
    message: IpcRequestMessage,
  ): Promise<void> {
    // If targeted at a specific cluster and not us, ignore
    if (
      message.targetClusterId !== undefined &&
      message.targetClusterId !== this.clusterId
    ) {
      return;
    }

    // Don't process our own broadcast via Redis since we ran it locally
    if (message.sourceClusterId === this.clusterId) {
      return;
    }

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
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }

    const reply: IpcReplyMessage = {
      id: message.id,
      clusterId: this.clusterId,
      action: message.action,
      success,
      result,
      error,
    };

    await this.publisher.publish(this.replyChannel, JSON.stringify(reply));
  }

  private handleIncomingReply(reply: IpcReplyMessage): void {
    // Check pending direct request
    const pending = this.pendingRequests.get(reply.id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingRequests.delete(reply.id);
      if (reply.success) {
        pending.resolve(reply.result);
      } else {
        pending.reject(new Error(reply.error ?? "IPC request failed"));
      }
      return;
    }

    // Check pending broadcast
    const broadcast = this.pendingBroadcasts.get(reply.id);
    if (broadcast) {
      broadcast.completedCount++;
      if (reply.success) {
        broadcast.replies.push({
          clusterId: reply.clusterId,
          result: reply.result,
        });
      }
      if (broadcast.completedCount >= broadcast.expectedCount) {
        clearTimeout(broadcast.timer);
        this.pendingBroadcasts.delete(reply.id);
        broadcast.resolve(broadcast.replies);
      }
    }
  }

  /**
   * Shuts down IPC listeners and connections.
   */
  async close(): Promise<void> {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("ClusterIpc closing"));
    }
    this.pendingRequests.clear();

    for (const broadcast of this.pendingBroadcasts.values()) {
      clearTimeout(broadcast.timer);
      broadcast.resolve(broadcast.replies);
    }
    this.pendingBroadcasts.clear();

    await this.subscriber
      .unsubscribe(this.requestChannel, this.replyChannel)
      .catch(() => {});
    await this.subscriber.quit().catch(() => {});
  }
}
