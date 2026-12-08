import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { DbContext } from "../context.js";

export interface StatsSeriesPoint {
  bucketStart: number;
  value: number;
}

export interface StatsMessageDelta {
  guildId: string;
  channelId: string;
  userId: string;
  bucketStart: Date;
  count: number;
}

export interface StatsVoiceDelta {
  guildId: string;
  channelId: string;
  userId: string;
  bucketStart: Date;
  seconds: number;
}

export interface StatsPeriodTotals {
  messages: number[];
  voice: number[];
  contributors: number[];
  joins: number[];
  leaves: number[];
  boosts: number[];
  unboosts: number[];
}

export interface StatsSnapshotAverages {
  members: number[];
  online: number[];
  voice: number[];
  channels: number[];
  boosts: number[];
}

interface RawSeriesRow {
  bucket: Date | string;
  total: bigint | number | string;
}

interface RawWindowRow {
  idx: number | bigint;
  messages?: bigint | number | string | null;
  voice?: bigint | number | string | null;
  contributors?: bigint | number | string | null;
  members?: bigint | number | string | null;
  online?: bigint | number | string | null;
  channels?: bigint | number | string | null;
  boosts?: bigint | number | string | null;
}

interface RawEventWindowRow extends RawWindowRow {
  type: string;
  total: bigint | number | string;
}

export interface StatsSnapshotCounts {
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
}

function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  return 0;
}

function emptyWindows(count: number): number[] {
  return new Array<number>(count).fill(0);
}

function indexOf(row: RawWindowRow): number {
  const index = Number(row.idx);
  return Number.isFinite(index) ? index : 0;
}

function windowValues(starts: readonly Date[]): Prisma.Sql {
  return Prisma.sql`(VALUES ${Prisma.join(
    starts.map(
      (start, index) =>
        Prisma.sql`(${index}, ${start.toISOString()}::timestamp)`,
    ),
  )})`;
}

function collectTotals<Row>(
  rows: readonly Row[],
  getKey: (row: Row) => string,
  getValue: (row: Row) => unknown,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(getKey(row), toNumber(getValue(row)));
  }
  return map;
}

const SeriesTables = new Set(["stats_message_buckets", "stats_voice_buckets"]);
const SeriesColumns = new Set(["count", "seconds"]);
const SeriesFilterColumns = new Set(["user_id", "channel_id"]);

export function createStatsHelpers(ctx: DbContext) {
  const { prisma } = ctx;

  async function groupedTotals(
    model: "statsMessageBucket" | "statsVoiceBucket",
    by: "userId" | "channelId",
    guildId: string,
    since: Date,
  ): Promise<Map<string, number>> {
    const groupField = by === "userId" ? "userId" : "channelId";
    const where = { guildId, bucketStart: { gte: since } };
    if (model === "statsMessageBucket") {
      const rows = await prisma.statsMessageBucket.groupBy({
        by: [groupField],
        where,
        _sum: { count: true },
      });
      return collectTotals(
        rows,
        (row) => row[groupField],
        (row) => row._sum.count,
      );
    }
    const rows = await prisma.statsVoiceBucket.groupBy({
      by: [groupField],
      where,
      _sum: { seconds: true },
    });
    return collectTotals(
      rows,
      (row) => row[groupField],
      (row) => row._sum.seconds,
    );
  }

  async function sliceSeries(
    table: "stats_message_buckets" | "stats_voice_buckets",
    column: "count" | "seconds",
    guildId: string,
    since: Date,
    bucketSeconds: number,
    filter?: { column: "user_id" | "channel_id"; value: string },
  ): Promise<StatsSeriesPoint[]> {
    if (!SeriesTables.has(table)) {
      throw new Error("Invalid stats series table.");
    }
    if (!SeriesColumns.has(column)) {
      throw new Error("Invalid stats series column.");
    }
    if (filter && !SeriesFilterColumns.has(filter.column)) {
      throw new Error("Invalid stats series filter column.");
    }
    const tableRef = Prisma.raw(table);
    const columnRef = Prisma.raw(column);
    const filterClause = filter
      ? Prisma.sql`AND ${Prisma.raw(filter.column)} = ${filter.value}`
      : Prisma.empty;

    const rows = await prisma.$queryRaw<RawSeriesRow[]>(Prisma.sql`
      SELECT to_timestamp(floor(extract(epoch FROM bucket_start) / ${bucketSeconds}::numeric) * ${bucketSeconds}::numeric) AS bucket,
             SUM(${columnRef})::bigint AS total
      FROM ${tableRef}
      WHERE guild_id = ${guildId} AND bucket_start >= ${since} ${filterClause}
      GROUP BY 1 ORDER BY 1`);
    return rows.map((row) => ({
      bucketStart: new Date(row.bucket).getTime(),
      value: toNumber(row.total),
    }));
  }

  return {
    async upsertSnapshot(
      guildId: string,
      capturedAt: Date,
      counts: StatsSnapshotCounts,
    ) {
      await prisma.statsSnapshot.upsert({
        where: { guildId_capturedAt: { guildId, capturedAt } },
        create: { guildId, capturedAt, ...counts },
        update: counts,
      });
    },
    async addMessageCounts(rows: readonly StatsMessageDelta[]) {
      if (rows.length === 0) return;
      const values = Prisma.join(
        rows.map(
          (row) => Prisma.sql`(
            ${randomUUID()}, ${row.guildId}, ${row.channelId}, ${row.userId},
            ${row.bucketStart.toISOString()}::timestamp, ${row.count}
          )`,
        ),
      );
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "stats_message_buckets" (
          "id", "guild_id", "channel_id", "user_id", "bucket_start", "count"
        )
        VALUES ${values}
        ON CONFLICT ("guild_id", "channel_id", "user_id", "bucket_start")
        DO UPDATE SET "count" = "stats_message_buckets"."count" + EXCLUDED."count"
      `);
    },
    async addVoiceSeconds(rows: readonly StatsVoiceDelta[]) {
      if (rows.length === 0) return;
      const values = Prisma.join(
        rows.map(
          (row) => Prisma.sql`(
            ${randomUUID()}, ${row.guildId}, ${row.channelId}, ${row.userId},
            ${row.bucketStart.toISOString()}::timestamp, ${row.seconds}
          )`,
        ),
      );
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "stats_voice_buckets" (
          "id", "guild_id", "channel_id", "user_id", "bucket_start", "seconds"
        )
        VALUES ${values}
        ON CONFLICT ("guild_id", "channel_id", "user_id", "bucket_start")
        DO UPDATE SET "seconds" = "stats_voice_buckets"."seconds" + EXCLUDED."seconds"
      `);
    },
    async periodTotals(
      guildId: string,
      starts: readonly Date[],
    ): Promise<StatsPeriodTotals> {
      const totals: StatsPeriodTotals = {
        messages: emptyWindows(starts.length),
        voice: emptyWindows(starts.length),
        contributors: emptyWindows(starts.length),
        joins: emptyWindows(starts.length),
        leaves: emptyWindows(starts.length),
        boosts: emptyWindows(starts.length),
        unboosts: emptyWindows(starts.length),
      };
      if (starts.length === 0) return totals;
      const windows = windowValues(starts);

      const [messageRows, voiceRows, eventRows] = await Promise.all([
        prisma.$queryRaw<RawWindowRow[]>(Prisma.sql`
          SELECT w.idx::int AS idx,
                 COALESCE(SUM(mb."count"), 0)::bigint AS messages,
                 COUNT(DISTINCT mb."user_id")::bigint AS contributors
          FROM ${windows} AS w(idx, since)
          LEFT JOIN "stats_message_buckets" mb
            ON mb."guild_id" = ${guildId} AND mb."bucket_start" >= w.since
          GROUP BY w.idx
          ORDER BY w.idx
        `),
        prisma.$queryRaw<RawWindowRow[]>(Prisma.sql`
          SELECT w.idx::int AS idx,
                 COALESCE(SUM(vb."seconds"), 0)::bigint AS voice
          FROM ${windows} AS w(idx, since)
          LEFT JOIN "stats_voice_buckets" vb
            ON vb."guild_id" = ${guildId} AND vb."bucket_start" >= w.since
          GROUP BY w.idx
          ORDER BY w.idx
        `),
        prisma.$queryRaw<RawEventWindowRow[]>(Prisma.sql`
          SELECT w.idx::int AS idx, e."type" AS type, COUNT(*)::bigint AS total
          FROM ${windows} AS w(idx, since)
          JOIN "stats_events" e
            ON e."guild_id" = ${guildId} AND e."created_at" >= w.since
          WHERE e."type" IN ('join', 'leave', 'boost', 'unboost')
          GROUP BY w.idx, e."type"
        `),
      ]);

      for (const row of messageRows) {
        const index = indexOf(row);
        totals.messages[index] = toNumber(row.messages);
        totals.contributors[index] = toNumber(row.contributors);
      }
      for (const row of voiceRows) {
        totals.voice[indexOf(row)] = toNumber(row.voice);
      }
      for (const row of eventRows) {
        const index = indexOf(row);
        const value = toNumber(row.total);
        if (row.type === "join") totals.joins[index] = value;
        else if (row.type === "leave") totals.leaves[index] = value;
        else if (row.type === "boost") totals.boosts[index] = value;
        else if (row.type === "unboost") totals.unboosts[index] = value;
      }
      return totals;
    },
    async snapshotAverages(
      guildId: string,
      starts: readonly Date[],
    ): Promise<StatsSnapshotAverages> {
      const averages: StatsSnapshotAverages = {
        members: emptyWindows(starts.length),
        online: emptyWindows(starts.length),
        voice: emptyWindows(starts.length),
        channels: emptyWindows(starts.length),
        boosts: emptyWindows(starts.length),
      };
      if (starts.length === 0) return averages;
      const rows = await prisma.$queryRaw<RawWindowRow[]>(Prisma.sql`
        SELECT w.idx::int AS idx,
               AVG(s."member_count")::float8 AS members,
               AVG(s."online_count")::float8 AS online,
               AVG(s."voice_count")::float8 AS voice,
               AVG(s."channel_count")::float8 AS channels,
               AVG(s."boost_count")::float8 AS boosts
        FROM ${windowValues(starts)} AS w(idx, since)
        LEFT JOIN "stats_snapshots" s
          ON s."guild_id" = ${guildId} AND s."captured_at" >= w.since
        GROUP BY w.idx
        ORDER BY w.idx
      `);
      for (const row of rows) {
        const index = indexOf(row);
        averages.members[index] = toNumber(row.members);
        averages.online[index] = toNumber(row.online);
        averages.voice[index] = toNumber(row.voice);
        averages.channels[index] = toNumber(row.channels);
        averages.boosts[index] = toNumber(row.boosts);
      }
      return averages;
    },
    createEvent: (
      guildId: string,
      type: string,
      userId?: string,
      metadata?: unknown,
    ) =>
      prisma.statsEvent.create({
        data: {
          guildId,
          type,
          userId: userId ?? null,
          ...(metadata === undefined
            ? {}
            : { metadata: metadata as Prisma.InputJsonValue }),
        },
      }),
    async purgeBefore(cutoff: Date) {
      const [snapshots, messageBuckets, voiceBuckets, events] =
        await Promise.all([
          prisma.statsSnapshot.deleteMany({
            where: { capturedAt: { lt: cutoff } },
          }),
          prisma.statsMessageBucket.deleteMany({
            where: { bucketStart: { lt: cutoff } },
          }),
          prisma.statsVoiceBucket.deleteMany({
            where: { bucketStart: { lt: cutoff } },
          }),
          prisma.statsEvent.deleteMany({
            where: { createdAt: { lt: cutoff } },
          }),
        ]);
      return {
        snapshots: snapshots.count,
        messageBuckets: messageBuckets.count,
        voiceBuckets: voiceBuckets.count,
        events: events.count,
      };
    },
    messageSeries: (
      guildId: string,
      since: Date,
      bucketSeconds: number,
      filter?: { column: "user_id" | "channel_id"; value: string },
    ) =>
      sliceSeries(
        "stats_message_buckets",
        "count",
        guildId,
        since,
        bucketSeconds,
        filter,
      ),
    voiceSeries: (
      guildId: string,
      since: Date,
      bucketSeconds: number,
      filter?: { column: "user_id" | "channel_id"; value: string },
    ) =>
      sliceSeries(
        "stats_voice_buckets",
        "seconds",
        guildId,
        since,
        bucketSeconds,
        filter,
      ),
    async sumMessages(guildId: string, since: Date) {
      const result = await prisma.statsMessageBucket.aggregate({
        where: { guildId, bucketStart: { gte: since } },
        _sum: { count: true },
      });
      return toNumber(result._sum.count);
    },
    async sumVoiceSeconds(guildId: string, since: Date) {
      const result = await prisma.statsVoiceBucket.aggregate({
        where: { guildId, bucketStart: { gte: since } },
        _sum: { seconds: true },
      });
      return toNumber(result._sum.seconds);
    },
    messageTotalsByUser: (guildId: string, since: Date) =>
      groupedTotals("statsMessageBucket", "userId", guildId, since),
    messageTotalsByChannel: (guildId: string, since: Date) =>
      groupedTotals("statsMessageBucket", "channelId", guildId, since),
    voiceTotalsByUser: (guildId: string, since: Date) =>
      groupedTotals("statsVoiceBucket", "userId", guildId, since),
    voiceTotalsByChannel: (guildId: string, since: Date) =>
      groupedTotals("statsVoiceBucket", "channelId", guildId, since),
    listEvents: (guildId: string, since: Date) =>
      prisma.statsEvent.findMany({
        where: { guildId, createdAt: { gte: since } },
        select: { type: true, createdAt: true },
      }),
    findLatestSnapshot: (guildId: string) =>
      prisma.statsSnapshot.findFirst({
        where: { guildId },
        orderBy: { capturedAt: "desc" },
      }),
    findSnapshotsSince: (guildId: string, since: Date) =>
      prisma.statsSnapshot.findMany({
        where: { guildId, capturedAt: { gte: since } },
        orderBy: { capturedAt: "asc" },
      }),
    findMessageBucketsForUser: (guildId: string, userId: string, since: Date) =>
      prisma.statsMessageBucket.findMany({
        where: { guildId, userId, bucketStart: { gte: since } },
        select: { bucketStart: true, channelId: true, count: true },
      }),
    findVoiceBucketsForUser: (guildId: string, userId: string, since: Date) =>
      prisma.statsVoiceBucket.findMany({
        where: { guildId, userId, bucketStart: { gte: since } },
        select: { bucketStart: true, channelId: true, seconds: true },
      }),
    listEventsForUser: (guildId: string, userId: string) =>
      prisma.statsEvent.findMany({
        where: { guildId, userId },
        orderBy: { createdAt: "asc" },
      }),
    async deleteUserData(guildId: string, userId: string) {
      const [messageBuckets, voiceBuckets, events] = await prisma.$transaction([
        prisma.statsMessageBucket.deleteMany({ where: { guildId, userId } }),
        prisma.statsVoiceBucket.deleteMany({ where: { guildId, userId } }),
        prisma.statsEvent.deleteMany({ where: { guildId, userId } }),
      ]);
      return {
        messageBuckets: messageBuckets.count,
        voiceBuckets: voiceBuckets.count,
        events: events.count,
      };
    },
  };
}
