import {
  type ListenerDefinition,
  type ModuleServices,
  mapWithConcurrency,
} from "@lumi/module-kit";
import type { GuildMember, Message, VoiceState } from "discord.js";
import { createDeltaSink, type DeltaSink } from "../../shared/delta-sink.js";
import {
  getStatsConfig,
  isIgnoredChannel,
  isIgnoredMember,
  type StatsConfig,
} from "./config.js";
import { MessageBucketMinutes, StatsModuleName } from "./constants.js";
import { bucketStart, splitMinutesBetween } from "./ranges.js";

interface CounterDelta {
  guildId: string;
  channelId: string;
  userId: string;
  bucketStart: number;
  amount: number;
}

interface StatsCounterSinks {
  messages: DeltaSink<CounterDelta>;
  voice: DeltaSink<CounterDelta>;
}

interface VoiceSession {
  guildId: string;
  channelId: string;
  userId: string;
  startedAt: number;
  lastEnabledAt: number;
}

export interface VoiceFlushOptions {
  guildId?: string;
  userId?: string;
  close?: boolean;
}

const voiceSessions = new Map<string, VoiceSession>();
let counterSinks: StatsCounterSinks | null = null;

const VoiceFlushConcurrency = 8;

function sessionKey(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}

function canTrackMember(
  config: StatsConfig,
  member: GuildMember | null | undefined,
): boolean {
  return Boolean(member && !isIgnoredMember(config, member));
}

function createCounterSink(
  services: ModuleServices,
  apply: (entries: readonly CounterDelta[]) => Promise<void>,
): DeltaSink<CounterDelta> {
  return createDeltaSink<CounterDelta>({
    label: "stats",
    keyOf: (entry) =>
      `${entry.guildId}\0${entry.channelId}\0${entry.userId}\0${entry.bucketStart}`,
    merge: (current, next) => ({
      ...current,
      amount: current.amount + next.amount,
    }),
    apply,
    logger: services.observability.logger,
  });
}

function sinks(services: ModuleServices): StatsCounterSinks {
  counterSinks ??= {
    messages: createCounterSink(services, (entries) =>
      services.db.stats.addMessageCounts(
        entries.map((entry) => ({
          guildId: entry.guildId,
          channelId: entry.channelId,
          userId: entry.userId,
          bucketStart: new Date(entry.bucketStart),
          count: entry.amount,
        })),
      ),
    ),
    voice: createCounterSink(services, (entries) =>
      services.db.stats.addVoiceSeconds(
        entries.map((entry) => ({
          guildId: entry.guildId,
          channelId: entry.channelId,
          userId: entry.userId,
          bucketStart: new Date(entry.bucketStart),
          seconds: entry.amount,
        })),
      ),
    ),
  };
  return counterSinks;
}

function writeSessionSlice(
  services: ModuleServices,
  session: VoiceSession,
  fromMs: number,
  toMs: number,
): void {
  for (const slice of splitMinutesBetween(fromMs, toMs)) {
    sinks(services).voice.add({
      guildId: session.guildId,
      channelId: session.channelId,
      userId: session.userId,
      bucketStart: slice.bucketStart.getTime(),
      amount: slice.seconds,
    });
  }
}

function closeVoiceSession(
  services: ModuleServices,
  key: string,
  session: VoiceSession,
  untilMs: number,
): void {
  voiceSessions.delete(key);
  writeSessionSlice(
    services,
    session,
    session.startedAt,
    Math.max(session.startedAt, untilMs),
  );
}

function advanceVoiceSession(
  services: ModuleServices,
  session: VoiceSession,
  nowMs: number,
): void {
  if (nowMs <= session.startedAt) return;
  writeSessionSlice(services, session, session.startedAt, nowMs);
  session.startedAt = nowMs;
  session.lastEnabledAt = nowMs;
}

export async function handleVoiceStateUpdate(
  oldState: VoiceState,
  newState: VoiceState,
  services: ModuleServices,
  now: number = Date.now(),
): Promise<void> {
  const guild = newState.guild ?? oldState.guild;
  if (!guild) return;
  const member = newState.member ?? oldState.member;
  if (!member || member.user.bot) return;

  const key = sessionKey(guild.id, member.id);
  const existing = voiceSessions.get(key);

  if (!services.modules.isEnabled(guild.id, StatsModuleName)) {
    if (existing) {
      closeVoiceSession(services, key, existing, existing.lastEnabledAt);
    }
    return;
  }

  const config = await getStatsConfig(services, guild.id);
  const newChannelId = newState.channelId;
  const shouldTrackNew =
    canTrackMember(config, member) &&
    Boolean(newChannelId) &&
    !isIgnoredChannel(config, newChannelId);

  if (existing) {
    existing.lastEnabledAt = now;
    const continues = shouldTrackNew && existing.channelId === newChannelId;
    if (!continues) closeVoiceSession(services, key, existing, now);
  }

  if (shouldTrackNew && newChannelId) {
    const current = voiceSessions.get(key);
    if (!current || current.channelId !== newChannelId) {
      voiceSessions.set(key, {
        guildId: guild.id,
        channelId: newChannelId,
        userId: member.id,
        startedAt: now,
        lastEnabledAt: now,
      });
    }
  }
}

export async function flushVoiceSessions(
  services: ModuleServices,
  now: number = Date.now(),
  options: VoiceFlushOptions = {},
): Promise<void> {
  const keys: string[] = [];
  for (const [key, session] of voiceSessions) {
    if (options.guildId && session.guildId !== options.guildId) continue;
    if (options.userId && session.userId !== options.userId) continue;
    keys.push(key);
  }

  await mapWithConcurrency(keys, VoiceFlushConcurrency, async (key) => {
    const session = voiceSessions.get(key);
    if (!session) return;

    if (options.close) {
      closeVoiceSession(services, key, session, now);
      return;
    }
    if (!services.modules.isEnabled(session.guildId, StatsModuleName)) {
      closeVoiceSession(services, key, session, session.lastEnabledAt);
      return;
    }
    advanceVoiceSession(services, session, now);
  });
}

export async function flushStatsCounters(): Promise<void> {
  if (!counterSinks) return;
  await Promise.all([
    counterSinks.messages.flush(),
    counterSinks.voice.flush(),
  ]);
}

export function discardPendingCounters(guildId: string, userId: string): number {
  if (!counterSinks) return 0;
  const matches = (entry: CounterDelta) =>
    entry.guildId === guildId && entry.userId === userId;
  return (
    counterSinks.messages.discard(matches) +
    counterSinks.voice.discard(matches)
  );
}

export async function shutdownStatsTracking(
  services: ModuleServices,
  now: number = Date.now(),
): Promise<void> {
  await flushVoiceSessions(services, now, { close: true });
  const current = counterSinks;
  counterSinks = null;
  if (!current) return;
  await Promise.all([current.messages.stop(), current.voice.stop()]);
}

async function recordEvent(
  services: ModuleServices,
  guildId: string,
  type: string,
  userId?: string,
  metadata?: unknown,
): Promise<void> {
  await services.db.stats.createEvent(guildId, type, userId, metadata);
}

const messageListener: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author.bot) return;
    if (!services.modules.isEnabled(message.guildId, StatsModuleName)) return;

    const config = await getStatsConfig(services, message.guildId);
    if (isIgnoredChannel(config, message.channelId)) return;
    if (message.member && isIgnoredMember(config, message.member)) return;

    sinks(services).messages.add({
      guildId: message.guildId,
      channelId: message.channelId,
      userId: message.author.id,
      bucketStart: bucketStart(new Date(), MessageBucketMinutes).getTime(),
      amount: 1,
    });
  },
};

const voiceListener: ListenerDefinition = {
  event: "voiceStateUpdate",
  async handler(
    oldState: VoiceState,
    newState: VoiceState,
    services: ModuleServices,
  ) {
    await handleVoiceStateUpdate(oldState, newState, services);
  },
};

const memberAddListener: ListenerDefinition = {
  event: "guildMemberAdd",
  async handler(member: GuildMember, services: ModuleServices) {
    if (!services.modules.isEnabled(member.guild.id, StatsModuleName)) return;
    await recordEvent(services, member.guild.id, "join", member.id);
  },
};

const memberRemoveListener: ListenerDefinition = {
  event: "guildMemberRemove",
  async handler(member: GuildMember, services: ModuleServices) {
    if (!services.modules.isEnabled(member.guild.id, StatsModuleName)) return;
    await flushVoiceSessions(services, Date.now(), {
      guildId: member.guild.id,
      userId: member.id,
      close: true,
    });
    await recordEvent(services, member.guild.id, "leave", member.id);
  },
};

const memberUpdateListener: ListenerDefinition = {
  event: "guildMemberUpdate",
  async handler(
    oldMember: GuildMember,
    newMember: GuildMember,
    services: ModuleServices,
  ) {
    if (!services.modules.isEnabled(newMember.guild.id, StatsModuleName)) {
      return;
    }
    const wasBoosting = Boolean(oldMember.premiumSince);
    const isBoosting = Boolean(newMember.premiumSince);
    if (wasBoosting === isBoosting) return;
    await recordEvent(
      services,
      newMember.guild.id,
      isBoosting ? "boost" : "unboost",
      newMember.id,
      { tier: newMember.guild.premiumTier },
    );
  },
};

const shardDisconnectListener: ListenerDefinition = {
  event: "shardDisconnect",
  async handler(_event: unknown, _shardId: unknown, services: ModuleServices) {
    await flushVoiceSessions(services);
    await flushStatsCounters();
  },
};

export const statsListeners: ListenerDefinition[] = [
  messageListener,
  voiceListener,
  memberAddListener,
  memberRemoveListener,
  memberUpdateListener,
  shardDisconnectListener,
];
