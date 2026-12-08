import type { ModuleServices } from "@lumi/module-kit";
import { type Lookback, LookbackValues } from "./constants.js";
import {
  aggregateAverageSeries,
  aggregateSeries,
  type RankedEntry,
  rangeStart,
  rankOf,
  sumInWindow,
  topEntries,
} from "./ranges.js";

type TotalsByLookback = Record<Lookback, number>;

export interface Counter {
  key: string;
  value: number;
}

export interface GuildTotals {
  messages: TotalsByLookback;
  voice: TotalsByLookback;
  contributors: TotalsByLookback;
  joins: TotalsByLookback;
  leaves: TotalsByLookback;
  boosts: TotalsByLookback;
  unboosts: TotalsByLookback;
}

export interface MessageStats {
  total: number;
  byUser: Map<string, number>;
  byChannel: Map<string, number>;
  series: number[];
  bucketMs: number;
  start: Date;
  end: Date;
}

export interface VoiceStats {
  totalSeconds: number;
  byUser: Map<string, number>;
  byChannel: Map<string, number>;
  series: number[];
  bucketMs: number;
  start: Date;
  end: Date;
}

export interface SnapshotStats {
  latest: {
    memberCount: number;
    onlineCount: number;
    idleCount: number;
    dndCount: number;
    offlineCount: number;
    voiceCount: number;
    channelCount: number;
    roleCount: number;
    boostCount: number;
    boostTier: number;
  } | null;
  memberSeries: number[];
  onlineSeries: number[];
  idleSeries: number[];
  dndSeries: number[];
  offlineSeries: number[];
  voiceSeries: number[];
  channelSeries: number[];
  boostSeries: number[];
  bucketMs: number;
  start: Date;
  end: Date;
  averages: {
    members: TotalsByLookback;
    online: TotalsByLookback;
    voice: TotalsByLookback;
    channels: TotalsByLookback;
    boosts: TotalsByLookback;
  };
}

export interface UserStats {
  userId: string;
  messages: TotalsByLookback;
  voice: TotalsByLookback;
  messageSeries: number[];
  voiceSeries: number[];
  topMessageChannels: Counter[];
  topVoiceChannels: Counter[];
  messageRank: number;
  messageRankTotal: number;
  voiceRank: number;
  voiceRankTotal: number;
  bucketMs: number;
  start: Date;
  end: Date;
}

export type TopType =
  "message-users" | "voice-users" | "message-channels" | "voice-channels";

export interface TopStats {
  type: TopType;
  entries: RankedEntry[];
  allEntries: RankedEntry[];
  page: number;
  totalPages: number;
  total: number;
  series: number[];
  bucketMs: number;
  start: Date;
  end: Date;
}

const HourMs = 3_600_000;
const DayMs = 24 * HourMs;

export function chartBucketMs(lookback: Lookback): number {
  if (lookback === "1d") return HourMs;
  if (lookback === "7d") return 6 * HourMs;
  return DayMs;
}

function emptyTotals(): TotalsByLookback {
  return { "1d": 0, "7d": 0, "30d": 0, "60d": 0 };
}

function totalsByWindows(values: readonly number[]): TotalsByLookback {
  const totals = emptyTotals();
  LookbackValues.forEach((lookback, index) => {
    totals[lookback] = values[index] ?? 0;
  });
  return totals;
}

function asNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  return 0;
}

function seriesFromRows(
  rows: ReadonlyArray<{ bucketStart: number; value: number }>,
  startMs: number,
  endMs: number,
  bucketMs: number,
): number[] {
  return aggregateSeries(rows, startMs, endMs, bucketMs);
}

export async function loadGuildTotals(
  services: ModuleServices,
  guildId: string,
  nowMs: number = Date.now(),
): Promise<GuildTotals> {
  const starts = LookbackValues.map((lookback) => rangeStart(lookback, nowMs));
  const totals = await services.db.stats.periodTotals(guildId, starts);

  return {
    messages: totalsByWindows(totals.messages),
    voice: totalsByWindows(totals.voice),
    contributors: totalsByWindows(totals.contributors),
    joins: totalsByWindows(totals.joins),
    leaves: totalsByWindows(totals.leaves),
    boosts: totalsByWindows(totals.boosts),
    unboosts: totalsByWindows(totals.unboosts),
  };
}

export async function loadMessageStats(
  services: ModuleServices,
  guildId: string,
  lookback: Lookback,
  nowMs: number = Date.now(),
): Promise<MessageStats> {
  const { stats } = services.db;
  const start = rangeStart(lookback, nowMs);
  const end = new Date(nowMs);
  const bucketMs = chartBucketMs(lookback);
  const bucketSeconds = Math.floor(bucketMs / 1000);

  const [total, byUser, byChannel, rows] = await Promise.all([
    stats.sumMessages(guildId, start),
    stats.messageTotalsByUser(guildId, start),
    stats.messageTotalsByChannel(guildId, start),
    stats.messageSeries(guildId, start, bucketSeconds),
  ]);

  return {
    total,
    byUser,
    byChannel,
    series: seriesFromRows(rows, start.getTime(), nowMs, bucketMs),
    bucketMs,
    start,
    end,
  };
}

export async function loadVoiceStats(
  services: ModuleServices,
  guildId: string,
  lookback: Lookback,
  nowMs: number = Date.now(),
): Promise<VoiceStats> {
  const { stats } = services.db;
  const start = rangeStart(lookback, nowMs);
  const end = new Date(nowMs);
  const bucketMs = chartBucketMs(lookback);
  const bucketSeconds = Math.floor(bucketMs / 1000);

  const [totalSeconds, byUser, byChannel, rows] = await Promise.all([
    stats.sumVoiceSeconds(guildId, start),
    stats.voiceTotalsByUser(guildId, start),
    stats.voiceTotalsByChannel(guildId, start),
    stats.voiceSeries(guildId, start, bucketSeconds),
  ]);

  return {
    totalSeconds,
    byUser,
    byChannel,
    series: seriesFromRows(rows, start.getTime(), nowMs, bucketMs),
    bucketMs,
    start,
    end,
  };
}

export async function loadSnapshotStats(
  services: ModuleServices,
  guildId: string,
  lookback: Lookback,
  nowMs: number = Date.now(),
): Promise<SnapshotStats> {
  const { stats } = services.db;
  const start = rangeStart(lookback, nowMs);
  const end = new Date(nowMs);
  const bucketMs = chartBucketMs(lookback);

  const [latest, rows, averagesByWindow] = await Promise.all([
    stats.findLatestSnapshot(guildId),
    stats.findSnapshotsSince(guildId, start),
    stats.snapshotAverages(
      guildId,
      LookbackValues.map((item) => rangeStart(item, nowMs)),
    ),
  ]);

  const series = (key: string): number[] =>
    aggregateAverageSeries(
      rows.map((row: Record<string, unknown>) => ({
        bucketStart: new Date(row.capturedAt as Date).getTime(),
        value: asNumber(row[key]),
      })),
      start.getTime(),
      nowMs,
      bucketMs,
    );

  return {
    latest: latest
      ? {
          memberCount: latest.memberCount,
          onlineCount: latest.onlineCount,
          idleCount: latest.idleCount,
          dndCount: latest.dndCount,
          offlineCount: latest.offlineCount,
          voiceCount: latest.voiceCount,
          channelCount: latest.channelCount,
          roleCount: latest.roleCount,
          boostCount: latest.boostCount,
          boostTier: latest.boostTier,
        }
      : null,
    memberSeries: series("memberCount"),
    onlineSeries: series("onlineCount"),
    idleSeries: series("idleCount"),
    dndSeries: series("dndCount"),
    offlineSeries: series("offlineCount"),
    voiceSeries: series("voiceCount"),
    channelSeries: series("channelCount"),
    boostSeries: series("boostCount"),
    bucketMs,
    start,
    end,
    averages: {
      members: totalsByWindows(averagesByWindow.members),
      online: totalsByWindows(averagesByWindow.online),
      voice: totalsByWindows(averagesByWindow.voice),
      channels: totalsByWindows(averagesByWindow.channels),
      boosts: totalsByWindows(averagesByWindow.boosts),
    },
  };
}

function totalsByLookback(
  rows: ReadonlyArray<{ bucketStart: number; value: number }>,
  nowMs: number,
): TotalsByLookback {
  const totals = emptyTotals();
  for (const lookback of LookbackValues) {
    totals[lookback] = sumInWindow(
      rows,
      rangeStart(lookback, nowMs).getTime(),
      nowMs,
    );
  }
  return totals;
}

function channelTotalsInWindow(
  rows: ReadonlyArray<{
    bucketStart: number;
    channelId: string;
    value: number;
  }>,
  startMs: number,
  endMs: number,
): Counter[] {
  const values = new Map<string, number>();
  for (const row of rows) {
    if (row.bucketStart < startMs || row.bucketStart >= endMs) continue;
    values.set(row.channelId, (values.get(row.channelId) ?? 0) + row.value);
  }
  return topEntries(values, 5);
}

export async function loadUserStats(
  services: ModuleServices,
  guildId: string,
  userId: string,
  lookback: Lookback,
  nowMs: number = Date.now(),
): Promise<UserStats> {
  const { stats } = services.db;
  const start60 = rangeStart("60d", nowMs);
  const start = rangeStart(lookback, nowMs);
  const bucketMs = chartBucketMs(lookback);

  const [messageRows, voiceRows, messageRanks, voiceRanks] = await Promise.all([
    stats.findMessageBucketsForUser(guildId, userId, start60),
    stats.findVoiceBucketsForUser(guildId, userId, start60),
    stats.messageTotalsByUser(guildId, start60),
    stats.voiceTotalsByUser(guildId, start60),
  ]);

  const messages = messageRows.map((row) => ({
    bucketStart: new Date(row.bucketStart).getTime(),
    value: row.count,
  }));
  const voices = voiceRows.map((row) => ({
    bucketStart: new Date(row.bucketStart).getTime(),
    value: row.seconds,
  }));
  const messageChannels = channelTotalsInWindow(
    messageRows.map((row) => ({
      bucketStart: new Date(row.bucketStart).getTime(),
      channelId: row.channelId,
      value: row.count,
    })),
    start.getTime(),
    nowMs,
  );
  const voiceChannels = channelTotalsInWindow(
    voiceRows.map((row) => ({
      bucketStart: new Date(row.bucketStart).getTime(),
      channelId: row.channelId,
      value: row.seconds,
    })),
    start.getTime(),
    nowMs,
  );

  const messageRank = rankOf(messageRanks, userId);
  const voiceRank = rankOf(voiceRanks, userId);

  return {
    userId,
    messages: totalsByLookback(messages, nowMs),
    voice: totalsByLookback(voices, nowMs),
    messageSeries: aggregateSeries(messages, start.getTime(), nowMs, bucketMs),
    voiceSeries: aggregateSeries(voices, start.getTime(), nowMs, bucketMs),
    topMessageChannels: messageChannels,
    topVoiceChannels: voiceChannels,
    messageRank: messageRank.rank,
    messageRankTotal: messageRank.total,
    voiceRank: voiceRank.rank,
    voiceRankTotal: voiceRank.total,
    bucketMs,
    start,
    end: new Date(nowMs),
  };
}

export function loadTopStats(
  type: TopType,
  stats: MessageStats | VoiceStats,
  page: number,
): TopStats {
  const isUser = type.endsWith("users");
  const source = isUser ? stats.byUser : stats.byChannel;
  const allEntries = topEntries(source, source.size);
  const perPage = 10;
  const totalPages = Math.max(1, Math.ceil(allEntries.length / perPage));
  const currentPage = Math.min(Math.max(1, Math.floor(page)), totalPages);
  const entries = allEntries.slice(
    (currentPage - 1) * perPage,
    currentPage * perPage,
  );

  return {
    type,
    entries,
    allEntries,
    page: currentPage,
    totalPages,
    total: allEntries.length,
    series: stats.series,
    bucketMs: stats.bucketMs,
    start: stats.start,
    end: stats.end,
  };
}
