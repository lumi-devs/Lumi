import type { ModuleServices } from "@lumi/module-kit";
import type { CardReply } from "@lumi/ui";
import {
  type Channel,
  type Client,
  type GuildMember,
  PermissionFlagsBits,
} from "discord.js";

interface SendableLogChannel {
  readonly isTextBased: () => boolean;
  readonly send: (options: CardReply) => Promise<unknown>;
  readonly guild: {
    readonly members: {
      readonly me: GuildMember | null;
    };
  };
  readonly permissionsFor: (
    member: GuildMember,
  ) => { has: (permission: bigint) => boolean } | null;
}

function routeKey(guildId: string, channelId: string): string {
  return `${guildId}:${channelId}`;
}

function asSendableChannel(channel: Channel | null): SendableLogChannel | null {
  if (!channel) return null;
  if (!channel.isTextBased()) return null;
  if (!("guild" in channel)) return null;
  if (!("send" in channel) || typeof channel.send !== "function") return null;
  if (
    !("permissionsFor" in channel) ||
    typeof channel.permissionsFor !== "function"
  ) {
    return null;
  }
  return channel as unknown as SendableLogChannel;
}

async function resolveChannel(
  services: ModuleServices,
  channelId: string,
): Promise<Channel | null> {
  const cached = services.client.channels.cache.get(channelId);
  if (cached) return cached;
  if (typeof services.client.channels.fetch !== "function") return null;
  try {
    return await services.client.channels.fetch(channelId);
  } catch {
    return null;
  }
}

export interface LogRuntimeOptions {
  readonly dedupeTtlMs?: number;
  readonly dedupeMaxEntries?: number;
  readonly routeRetryMs?: number;
  readonly routeMaxEntries?: number;
}

/**
 * Process-local logging state: a bounded dedupe window so repeated gateway
 * events (or the audit-log echo of the same action) only post once, and a
 * short-lived route disable flag so a deleted or unreadable channel produces
 * one warning instead of one failed send per event.
 */
export class LogRuntime {
  private readonly seen = new Map<string, number>();
  private readonly disabled = new Map<string, number>();
  private readonly dedupeTtlMs: number;
  private readonly dedupeMaxEntries: number;
  private readonly routeRetryMs: number;
  private readonly routeMaxEntries: number;

  constructor(options: LogRuntimeOptions = {}) {
    this.dedupeTtlMs = options.dedupeTtlMs ?? 10_000;
    this.dedupeMaxEntries = options.dedupeMaxEntries ?? 2048;
    this.routeRetryMs = options.routeRetryMs ?? 60_000;
    this.routeMaxEntries = options.routeMaxEntries ?? 512;
  }

  claim(key: string, now: number = Date.now()): boolean {
    const seenAt = this.seen.get(key);
    if (seenAt !== undefined && now - seenAt < this.dedupeTtlMs) {
      return false;
    }
    if (seenAt !== undefined) this.seen.delete(key);
    while (this.seen.size >= this.dedupeMaxEntries) {
      const oldest = this.seen.keys().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
    this.seen.set(key, now);
    return true;
  }

  claimMany(keys: readonly string[], now: number = Date.now()): void {
    for (const key of keys) this.claim(key, now);
  }

  isRouteDisabled(
    guildId: string,
    channelId: string,
    now: number = Date.now(),
  ): boolean {
    const key = routeKey(guildId, channelId);
    const until = this.disabled.get(key);
    if (until === undefined) return false;
    if (until <= now) {
      this.disabled.delete(key);
      return false;
    }
    return true;
  }

  async send(
    services: ModuleServices,
    guildId: string,
    channelId: string,
    card: CardReply,
  ): Promise<boolean> {
    if (!channelId) return false;
    if (this.isRouteDisabled(guildId, channelId)) return false;

    const channel = asSendableChannel(
      await resolveChannel(services, channelId),
    );
    if (!channel) {
      this.disableRoute(services, guildId, channelId, "channel missing");
      return false;
    }

    const me = channel.guild.members.me;
    const permissions = me ? channel.permissionsFor(me) : null;
    if (
      !permissions?.has(PermissionFlagsBits.SendMessages) ||
      !permissions.has(PermissionFlagsBits.ViewChannel)
    ) {
      this.disableRoute(
        services,
        guildId,
        channelId,
        "missing View Channel or Send Messages",
      );
      return false;
    }

    try {
      await channel.send(card);
      return true;
    } catch (error) {
      this.disableRoute(services, guildId, channelId, "send failed");
      services.observability?.logger?.warn?.("[logging] log send failed", {
        guildId,
        channelId,
        error,
      });
      return false;
    }
  }

  reset(): void {
    this.seen.clear();
    this.disabled.clear();
  }

  private disableRoute(
    services: ModuleServices,
    guildId: string,
    channelId: string,
    reason: string,
  ): void {
    if (this.isRouteDisabled(guildId, channelId)) return;
    const key = routeKey(guildId, channelId);
    while (this.disabled.size >= this.routeMaxEntries) {
      const oldest = this.disabled.keys().next().value;
      if (oldest === undefined) break;
      this.disabled.delete(oldest);
    }
    this.disabled.set(key, Date.now() + this.routeRetryMs);
    services.observability?.logger?.warn?.(
      "[logging] disabled log route until it is readable",
      { guildId, channelId, reason },
    );
  }
}

export const logRuntime = new LogRuntime();

/**
 * Discord only delivers a guild's events to the shard that owns it. This guard
 * makes that explicit so a listener invoked in-process for another shard's
 * cached guild (or in tests) cannot post to the wrong destination.
 */
export function isGuildOnThisProcess(
  client: Client,
  guild: { readonly shardId: number },
): boolean {
  const ids = client.shard?.ids;
  if (!ids || ids.length === 0) return true;
  return ids.includes(guild.shardId);
}
