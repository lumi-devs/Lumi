import { logger } from "@lumi/observability";
import type { AfkEntry, Prisma } from "@prisma/client";
import { createTieredRecordCache } from "../cache.js";
import type { DbContext } from "../context.js";

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

const TerminalReminderStatuses = ["delivered", "cancelled", "failed"] as const;

const TempVcChannelPositiveTtlMs = 60_000;
const TempVcChannelNegativeTtlMs = 30_000;

interface CachedTempVcRecord {
  guildId: string;
  channelId: string;
  ownerId: string;
  panelMessageId: string | null;
  expiresAt: Date | string | null;
}

interface TempVcRow {
  guildId: string;
  channelId: string;
  ownerId: string;
  panelMessageId: string | null;
  expiresAt: Date | null;
}

const TempVcSweepPageSize = 200;

function toCachedTempVcRecord(row: TempVcRow): CachedTempVcRecord {
  return {
    guildId: row.guildId,
    channelId: row.channelId,
    ownerId: row.ownerId,
    panelMessageId: row.panelMessageId,
    expiresAt: row.expiresAt,
  };
}

export interface ReminderCreateInput {
  guildId: string;
  userId: string;
  channelId: string | null;
  message: string;
  remindAt: Date;
  recurringCron: string | null;
}

export function createUtilityHelpers(ctx: DbContext) {
  const { prisma, cache } = ctx;
  const afkCache = createTieredRecordCache<AfkEntry | null>(cache, {
    prefix: "lumi:afk:entry:",
    positiveTtlMs: 60_000,
    negativeTtlMs: 30_000,
    maxEntries: 5_000,
  });
  const tempVcCache = createTieredRecordCache<CachedTempVcRecord>(cache, {
    prefix: "lumi:tempvc:ch:",
    positiveTtlMs: TempVcChannelPositiveTtlMs,
    negativeTtlMs: TempVcChannelNegativeTtlMs,
    maxEntries: 5_000,
  });

  return {
    afk: {
      findEntry: (guildId: string, userId: string) =>
        afkCache.getOrLoad(`${guildId}:${userId}`, () =>
          prisma.afkEntry
            .findUnique({
              where: { guildId_userId: { guildId, userId } },
            })
            .catch(() => null),
        ),
      listEntries: async (
        guildId: string,
        userIds: string[],
      ): Promise<AfkEntry[]> => {
        if (userIds.length === 0) return [];
        const uniqueUserIds = [...new Set(userIds)];
        const missingUserIds = new Set<string>();
        let batchPromise: Promise<Map<string, AfkEntry>> | undefined;

        const loadBatch = (userId: string): Promise<AfkEntry | null> => {
          missingUserIds.add(userId);
          if (!batchPromise) {
            batchPromise = Promise.resolve().then(async () => {
              const ids = [...missingUserIds];
              missingUserIds.clear();
              batchPromise = undefined;
              const rows = await prisma.afkEntry.findMany({
                where: { guildId, userId: { in: ids } },
              });
              return new Map(rows.map((row) => [row.userId, row]));
            });
          }
          return batchPromise.then((map) => map.get(userId) ?? null);
        };

        const results = await Promise.all(
          uniqueUserIds.map((userId) =>
            afkCache.getOrLoad(`${guildId}:${userId}`, () => loadBatch(userId)),
          ),
        );
        return results.filter((entry): entry is AfkEntry => entry !== null);
      },
      upsertEntry: async (guildId: string, userId: string, reason: string) => {
        const entry = await prisma.afkEntry.upsert({
          where: { guildId_userId: { guildId, userId } },
          update: { reason, createdAt: new Date() },
          create: { guildId, userId, reason },
        });
        await afkCache.set(`${guildId}:${userId}`, entry);
        return entry;
      },
      deleteEntry: async (guildId: string, userId: string) => {
        try {
          const deleted = await prisma.afkEntry.delete({
            where: { guildId_userId: { guildId, userId } },
          });
          await afkCache.set(`${guildId}:${userId}`, null);
          return deleted;
        } catch (error) {
          if (isPrismaErrorCode(error, "P2025")) {
            await afkCache.set(`${guildId}:${userId}`, null);
          }
          throw error;
        }
      },
      deleteByUser: async (guildId: string, userId: string) => {
        const result = await prisma.afkEntry.deleteMany({
          where: { guildId, userId },
        });
        await afkCache.set(`${guildId}:${userId}`, null);
        return result;
      },
      setRemovalCooldown: async (
        guildId: string,
        userId: string,
        ttlMs: number,
      ): Promise<void> => {
        try {
          await cache.set(`lumi:afk:cd:removal:${guildId}:${userId}`, 1, ttlMs);
        } catch {
          return;
        }
      },
      isRemovalCooldown: async (
        guildId: string,
        userId: string,
      ): Promise<boolean> => {
        try {
          const value = await cache.get<number>(
            `lumi:afk:cd:removal:${guildId}:${userId}`,
          );
          return value !== null && value !== undefined;
        } catch {
          return false;
        }
      },
    },
    reminders: {
      listActive: (guildId: string, userId: string, limit = 25) =>
        prisma.reminder.findMany({
          where: {
            guildId,
            userId,
            status: { notIn: [...TerminalReminderStatuses] },
          },
          orderBy: { remindAt: "asc" },
          take: limit,
        }),
      countActive: (guildId: string, userId: string) =>
        prisma.reminder.count({
          where: {
            guildId,
            userId,
            status: { notIn: [...TerminalReminderStatuses] },
          },
        }),
      listByUser: (guildId: string, userId: string) =>
        prisma.reminder.findMany({
          where: { guildId, userId },
          orderBy: { remindAt: "asc" },
        }),
      deleteByUser: (guildId: string, userId: string) =>
        prisma.reminder.deleteMany({ where: { guildId, userId } }),
      findExact: (id: string, guildId: string, userId: string) =>
        prisma.reminder.findFirst({
          where: { id, guildId, userId },
        }),
      findPrefixMatches: (
        guildId: string,
        userId: string,
        prefix: string,
        take = 2,
      ) =>
        prisma.reminder.findMany({
          where: {
            guildId,
            userId,
            id: { startsWith: prefix },
            status: { notIn: [...TerminalReminderStatuses] },
          },
          orderBy: { remindAt: "asc" },
          take,
        }),
      create: (input: ReminderCreateInput) =>
        prisma.reminder.create({
          data: {
            guildId: input.guildId,
            userId: input.userId,
            channelId: input.channelId,
            message: input.message,
            remindAt: input.remindAt,
            recurringCron: input.recurringCron,
            status: "pending",
          },
        }),
      cancel: (reminder: { id: string; guildId: string; userId: string }) =>
        prisma.reminder.updateMany({
          where: {
            id: reminder.id,
            guildId: reminder.guildId,
            userId: reminder.userId,
            status: { notIn: [...TerminalReminderStatuses] },
          },
          data: { status: "cancelled", claimedAt: null },
        }),
      clear: (guildId: string, userId: string) =>
        prisma.reminder.updateMany({
          where: {
            guildId,
            userId,
            status: { notIn: [...TerminalReminderStatuses] },
          },
          data: { status: "cancelled", claimedAt: null },
        }),
      snooze: (
        reminder: { id: string; guildId: string; userId: string },
        remindAt: Date,
      ) =>
        prisma.reminder.updateMany({
          where: {
            id: reminder.id,
            guildId: reminder.guildId,
            userId: reminder.userId,
            status: { notIn: [...TerminalReminderStatuses] },
          },
          data: { remindAt, status: "pending", claimedAt: null },
        }),
      reclaimStale: (staleBefore: Date) =>
        prisma.reminder.updateMany({
          where: {
            status: "processing",
            OR: [
              { claimedAt: { lte: staleBefore } },
              { claimedAt: null },
            ],
          },
          data: { status: "pending", claimedAt: null },
        }),
      findDue: (where: unknown, limit = 100) =>
        prisma.reminder.findMany({
          where: where as Prisma.ReminderWhereInput,
          orderBy: { remindAt: "asc" },
          take: limit,
        }),
      claim: (id: string, status: string, claimedAt: Date) =>
        prisma.reminder.updateMany({
          where: { id, status },
          data: { status: "processing", claimedAt },
        }),
      markDelivered: (
        id: string,
        deliveredAt: Date,
        nextRemindAt?: Date | null,
      ) => {
        const recurring = nextRemindAt !== null && nextRemindAt !== undefined;
        return prisma.reminder.updateMany({
          where: { id, status: "processing" },
          data: {
            status: recurring ? "pending" : "delivered",
            deliveredAt,
            claimedAt: null,
            ...(recurring ? { remindAt: nextRemindAt } : {}),
          },
        });
      },
      markFailed: (id: string, deliveredAt?: Date | null) =>
        prisma.reminder.updateMany({
          where: { id, status: "processing" },
          data: {
            status: "failed",
            claimedAt: null,
            ...(deliveredAt ? { deliveredAt } : {}),
          },
        }),
      markRetry: (id: string, data: Prisma.ReminderUpdateManyMutationInput) =>
        prisma.reminder.updateMany({
          where: { id, status: "processing" },
          data: { ...data, claimedAt: null },
        }),
      deleteRetention: (where: unknown) =>
        prisma.reminder.deleteMany({
          where: where as Prisma.ReminderWhereInput,
        }),
    },
    tempvc: {
      /**
       * Looks up a managed temp VC record by channelId using L1 memory cache,
       * Redis L2 cache (with negative caching for regular channels), and
       * singleflight request coalescing.
       */
      findChannel: (channelId: string): Promise<CachedTempVcRecord | null> =>
        tempVcCache.getOrLoad(channelId, async () => {
          const row = await prisma.tempVcChannel.findUnique({
            where: { channelId },
          });
          return row ? toCachedTempVcRecord(row) : null;
        }),
      listOwned: (guildId: string, ownerId: string) =>
        prisma.tempVcChannel.findMany({
          where: { guildId, ownerId },
          orderBy: { createdAt: "desc" },
        }),
      listGuildPage: (guildId: string, afterId: string | null) =>
        prisma.tempVcChannel.findMany({
          where: { guildId, ...(afterId ? { id: { gt: afterId } } : {}) },
          orderBy: { id: "asc" },
          take: TempVcSweepPageSize,
        }),
      create: async (data: Prisma.TempVcChannelUncheckedCreateInput) => {
        try {
          const row = await prisma.tempVcChannel.create({ data });
          await tempVcCache.set(row.channelId, toCachedTempVcRecord(row));
          return true;
        } catch (error) {
          if (isPrismaErrorCode(error, "P2002")) return false;
          throw error;
        }
      },
      update: async (channelId: string, data: Record<string, unknown>) => {
        try {
          const row = await prisma.tempVcChannel.update({
            where: { channelId },
            data: data as Prisma.TempVcChannelUpdateInput,
          });
          await tempVcCache.set(channelId, toCachedTempVcRecord(row));
          return true;
        } catch (error) {
          if (isPrismaErrorCode(error, "P2025")) {
            await tempVcCache.set(channelId, null);
            return false;
          }
          throw error;
        }
      },
      compareAndSetOwner: async (
        channelId: string,
        expectedOwnerId: string,
        ownerId: string,
      ) => {
        const result = await prisma.tempVcChannel.updateMany({
          where: { channelId, ownerId: expectedOwnerId },
          data: { ownerId },
        });
        if (result.count === 0) {
          await tempVcCache.invalidate(channelId);
          return false;
        }
        const row = await prisma.tempVcChannel.findUnique({
          where: { channelId },
        });
        await tempVcCache.set(
          channelId,
          row ? toCachedTempVcRecord(row) : null,
        );
        return true;
      },
      delete: async (channelId: string) => {
        try {
          await prisma.tempVcChannel.delete({ where: { channelId } });
          await tempVcCache.set(channelId, null);
        } catch (error) {
          if (isPrismaErrorCode(error, "P2025")) {
            await tempVcCache.set(channelId, null);
            return;
          }
          throw error;
        }
      },
      deleteByOwner: async (guildId: string, ownerId: string) => {
        const owned = await prisma.tempVcChannel.findMany({
          where: { guildId, ownerId },
          select: { channelId: true },
        });
        const result = await prisma.tempVcChannel.deleteMany({
          where: { guildId, ownerId },
        });
        await Promise.all(
          owned.map((item) => tempVcCache.set(item.channelId, null)),
        );
        return result;
      },
      deleteByGuild: async (guildId: string) => {
        const owned = await prisma.tempVcChannel.findMany({
          where: { guildId },
          select: { channelId: true },
        });
        const result = await prisma.tempVcChannel.deleteMany({
          where: { guildId },
        });
        await Promise.all(
          owned.map((item) => tempVcCache.set(item.channelId, null)),
        );
        return result;
      },
      count: (where: Prisma.TempVcChannelWhereInput) =>
        prisma.tempVcChannel.count({ where }),
      listExpired: () =>
        prisma.tempVcChannel.findMany({
          where: { expiresAt: { not: null, lte: new Date() } },
          orderBy: { expiresAt: "asc" },
          take: TempVcSweepPageSize,
        }),
      claimCreateCooldown: async (key: string, cooldownMs: number) => {
        try {
          return await cache.setNx(key, "1", cooldownMs);
        } catch (error) {
          logger.warn("tempvc cooldown redis check failed", { key, error });
          return true;
        }
      },
    },
  };
}
