import type { Prisma, VoiceRole } from "@prisma/client";
import { createTieredRecordCache } from "../cache.js";
import type { DbContext } from "../context.js";

export interface AutorolePendingUpsertInput {
  guildId: string;
  userId: string;
  roleIds: string[];
  assignAt: Date;
  nextAttemptAt: Date;
}

export interface AutorolePendingAttemptInput {
  attempts: number;
  nextAttemptAt: Date;
}

export interface AutoroleDueFilters {
  guildId?: string;
  userId?: string;
}

export interface BulkRoleJobAddInput {
  guildId: string;
  roleId: string;
  action: string;
  filter: unknown;
  targets: string[];
  total: number;
  createdBy: string;
}

export interface BulkRoleJobUpdateInput {
  status?: string;
  targetCursor?: number;
  processed?: number;
  failed?: number;
  attempts?: number;
  total?: number;
  lastError?: string | null;
}

export interface BulkRoleJobProgressInput {
  status: string;
  targetCursor: number;
  processed: number;
  failed: number;
  attempts: number;
  lastError: string | null;
}

export interface VoiceRoleMappingInput {
  guildId: string;
  channelId: string;
  categoryId: string | null;
  roleId: string;
  graceSeconds: number;
}

export interface VoiceSessionInput {
  guildId: string;
  userId: string;
  channelId: string;
  roleId: string;
  nowMs: number;
}

const VoiceRoleMappingPositiveTtlMs = 60_000;
const VoiceRoleMappingNegativeTtlMs = 30_000;

export function createRoleHelpers(ctx: DbContext) {
  const { prisma, cache } = ctx;
  const voiceRoleMappingCache = createTieredRecordCache<VoiceRole>(cache, {
    prefix: "lumi:voicerole:map:",
    positiveTtlMs: VoiceRoleMappingPositiveTtlMs,
    negativeTtlMs: VoiceRoleMappingNegativeTtlMs,
    maxEntries: 5_000,
  });
  const voiceRoleGuildListCache = createTieredRecordCache<VoiceRole[]>(cache, {
    prefix: "lumi:voicerole:guild:",
    positiveTtlMs: VoiceRoleMappingPositiveTtlMs,
    negativeTtlMs: VoiceRoleMappingNegativeTtlMs,
    maxEntries: 2_000,
  });

  const voiceRoleKey = (guildId: string, channelId: string): string =>
    `${guildId}:${channelId}`;

  return {
    autorole: {
      findByUser: (guildId: string, userId: string) =>
        prisma.autorolePending
          .findUnique({
            where: {
              guildId_userId: { guildId, userId },
            },
          })
          .catch(() => null),
      upsertPending: (input: AutorolePendingUpsertInput) =>
        prisma.autorolePending.upsert({
          where: {
            guildId_userId: {
              guildId: input.guildId,
              userId: input.userId,
            },
          },
          update: {
            roleIds: input.roleIds,
            assignAt: input.assignAt,
            nextAttemptAt: input.nextAttemptAt,
            attempts: 0,
          },
          create: {
            guildId: input.guildId,
            userId: input.userId,
            roleIds: input.roleIds,
            assignAt: input.assignAt,
            nextAttemptAt: input.nextAttemptAt,
          },
        }),
      listDue: (
        nowMs: number,
        limit: number,
        filters: AutoroleDueFilters = {},
      ) =>
        prisma.autorolePending.findMany({
          where: {
            nextAttemptAt: { lte: new Date(nowMs) },
            ...(filters.guildId ? { guildId: filters.guildId } : {}),
            ...(filters.userId ? { userId: filters.userId } : {}),
          },
          orderBy: { nextAttemptAt: "asc" },
          take: limit,
        }),
      recordAttempt: (id: string, input: AutorolePendingAttemptInput) =>
        prisma.autorolePending
          .update({
            where: { id },
            data: {
              attempts: input.attempts,
              nextAttemptAt: input.nextAttemptAt,
            },
          })
          .catch(() => null),
      defer: (id: string, nextAttemptAt: Date) =>
        prisma.autorolePending
          .update({
            where: { id },
            data: { nextAttemptAt },
          })
          .catch(() => null),
      release: (guildId: string, now: Date) =>
        prisma.autorolePending.updateMany({
          where: { guildId },
          data: { nextAttemptAt: now },
        }),
      count: (guildId: string) =>
        prisma.autorolePending.count({ where: { guildId } }),
      async cancel(guildId: string, userId?: string): Promise<number> {
        const result = await prisma.autorolePending.deleteMany({
          where: { guildId, ...(userId ? { userId } : {}) },
        });
        return result.count;
      },
      deletePending: (id: string) =>
        prisma.autorolePending.delete({ where: { id } }).catch(() => undefined),
    },
    bulkRole: {
      create: (input: BulkRoleJobAddInput) =>
        prisma.bulkRoleJob.create({
          data: {
            guildId: input.guildId,
            roleId: input.roleId,
            action: input.action,
            filter: input.filter as Prisma.InputJsonValue,
            targets: input.targets,
            status: "pending",
            total: input.total,
            createdBy: input.createdBy,
          },
        }),
      listRunnable: (limit: number) =>
        prisma.bulkRoleJob.findMany({
          where: { status: { in: ["pending", "running"] } },
          orderBy: { createdAt: "asc" },
          take: limit,
        }),
      claim: (jobId: string, leaseMs: number) =>
        prisma.bulkRoleJob.updateMany({
          where: {
            id: jobId,
            OR: [
              { status: "pending" },
              {
                status: "running",
                updatedAt: { lt: new Date(Date.now() - leaseMs) },
              },
            ],
          },
          data: { status: "running" },
        }),
      find: (guildId: string, jobId: string) =>
        prisma.bulkRoleJob.findFirst({
          where: { id: jobId, guildId },
        }),
      listGuild: (guildId: string, limit: number) =>
        prisma.bulkRoleJob.findMany({
          where: { guildId },
          orderBy: { createdAt: "desc" },
          take: limit,
        }),
      listByCreator: (guildId: string, userId: string) =>
        prisma.bulkRoleJob.findMany({
          where: { guildId, createdBy: userId },
          orderBy: { createdAt: "desc" },
        }),
      anonymiseCreator: (guildId: string, userId: string) =>
        prisma.bulkRoleJob.updateMany({
          where: { guildId, createdBy: userId },
          data: { createdBy: "deleted-user" },
        }),
      async update(
        jobId: string,
        input: BulkRoleJobUpdateInput,
      ): Promise<void> {
        const update: Prisma.BulkRoleJobUpdateInput = {};
        if (input.status !== undefined) update.status = input.status;
        if (input.targetCursor !== undefined)
          update.targetCursor = input.targetCursor;
        if (input.processed !== undefined) update.processed = input.processed;
        if (input.failed !== undefined) update.failed = input.failed;
        if (input.attempts !== undefined) update.attempts = input.attempts;
        if (input.total !== undefined) update.total = input.total;
        if (input.lastError !== undefined) update.lastError = input.lastError;
        if (Object.keys(update).length === 0) return;
        await prisma.bulkRoleJob
          .update({ where: { id: jobId }, data: update })
          .catch(() => undefined);
      },
      async recordProgress(
        jobId: string,
        input: BulkRoleJobProgressInput,
      ): Promise<void> {
        await prisma.bulkRoleJob
          .updateMany({
            where: {
              id: jobId,
              status: { notIn: ["completed", "cancelled", "failed"] },
            },
            data: {
              status: input.status,
              targetCursor: input.targetCursor,
              processed: input.processed,
              failed: input.failed,
              attempts: input.attempts,
              lastError: input.lastError,
            },
          })
          .catch(() => undefined);
      },
      updateStatus: (jobId: string, status: string) =>
        prisma.bulkRoleJob.update({
          where: { id: jobId },
          data: { status },
        }),
    },
    voiceRole: {
      /**
       * Lists voice role mappings for a guild using L1 + Redis L2 caching
       * with negative caching when no mappings exist.
       */
      listMappings: async (guildId: string): Promise<VoiceRole[]> =>
        (await voiceRoleGuildListCache.getOrLoad(guildId, async () => {
          const rows = await prisma.voiceRole.findMany({
            where: { guildId },
            orderBy: { channelId: "asc" },
          });
          return rows.length > 0 ? rows : null;
        })) ?? [],
      /**
       * Looks up a voice role mapping by guildId and channelId using L1 + Redis
       * L2 caching with negative caching for unmapped channels.
       */
      findMapping: (
        guildId: string,
        channelId: string,
      ): Promise<VoiceRole | null> =>
        voiceRoleMappingCache.getOrLoad(voiceRoleKey(guildId, channelId), () =>
          prisma.voiceRole.findUnique({
            where: { guildId_channelId: { guildId, channelId } },
          }),
        ),
      async upsertMapping(input: VoiceRoleMappingInput): Promise<VoiceRole> {
        const row = await prisma.voiceRole.upsert({
          where: {
            guildId_channelId: {
              guildId: input.guildId,
              channelId: input.channelId,
            },
          },
          update: {
            categoryId: input.categoryId,
            roleId: input.roleId,
            graceSeconds: input.graceSeconds,
            enabled: true,
          },
          create: {
            guildId: input.guildId,
            channelId: input.channelId,
            categoryId: input.categoryId,
            roleId: input.roleId,
            graceSeconds: input.graceSeconds,
          },
        });
        await Promise.all([
          voiceRoleMappingCache.set(
            voiceRoleKey(input.guildId, input.channelId),
            row,
          ),
          voiceRoleGuildListCache.invalidate(input.guildId),
        ]);
        return row;
      },
      async deleteMapping(
        guildId: string,
        channelId: string,
      ): Promise<boolean> {
        const result = await prisma.voiceRole.deleteMany({
          where: { guildId, channelId },
        });
        await Promise.all([
          voiceRoleMappingCache.set(voiceRoleKey(guildId, channelId), null),
          voiceRoleGuildListCache.invalidate(guildId),
        ]);
        return result.count > 0;
      },
      async setEnabled(
        guildId: string,
        channelId: string,
        enabled: boolean,
      ): Promise<VoiceRole | null> {
        const existing = await prisma.voiceRole.findUnique({
          where: { guildId_channelId: { guildId, channelId } },
        });
        if (!existing) {
          await voiceRoleMappingCache.set(
            voiceRoleKey(guildId, channelId),
            null,
          );
          return null;
        }
        const updated = await prisma.voiceRole.update({
          where: { id: existing.id },
          data: { enabled },
        });
        await Promise.all([
          voiceRoleMappingCache.set(voiceRoleKey(guildId, channelId), updated),
          voiceRoleGuildListCache.invalidate(guildId),
        ]);
        return updated;
      },
      upsertSession: (input: VoiceSessionInput) =>
        prisma.voiceRoleSession.upsert({
          where: {
            guildId_userId_channelId_roleId: {
              guildId: input.guildId,
              userId: input.userId,
              channelId: input.channelId,
              roleId: input.roleId,
            },
          },
          update: {
            graceUntil: null,
            joinedAt: new Date(input.nowMs),
          },
          create: {
            guildId: input.guildId,
            userId: input.userId,
            channelId: input.channelId,
            roleId: input.roleId,
            joinedAt: new Date(input.nowMs),
          },
        }),
      findSessions: (guildId: string, userId: string, channelId: string) =>
        prisma.voiceRoleSession.findMany({
          where: { guildId, userId, channelId },
        }),
      findSessionsForChannel: (guildId: string, channelId: string) =>
        prisma.voiceRoleSession.findMany({
          where: { guildId, channelId },
          orderBy: { joinedAt: "asc" },
        }),
      listSessions: (guildId: string, limit: number) =>
        prisma.voiceRoleSession.findMany({
          where: { guildId },
          orderBy: { joinedAt: "asc" },
          take: limit,
        }),
      listSessionsForUser: (guildId: string, userId: string) =>
        prisma.voiceRoleSession.findMany({
          where: { guildId, userId },
          orderBy: { joinedAt: "asc" },
        }),
      deleteSessionsForUser: (guildId: string, userId: string) =>
        prisma.voiceRoleSession.deleteMany({ where: { guildId, userId } }),
      markSessionGrace: (sessionId: string, graceUntil: Date) =>
        prisma.voiceRoleSession.update({
          where: { id: sessionId },
          data: { graceUntil },
        }),
      deleteSession: (sessionId: string) =>
        prisma.voiceRoleSession
          .delete({ where: { id: sessionId } })
          .catch(() => undefined),
      listExpiredSessions: (nowMs: number, limit: number) =>
        prisma.voiceRoleSession.findMany({
          where: { graceUntil: { not: null, lte: new Date(nowMs) } },
          orderBy: { graceUntil: "asc" },
          take: limit,
        }),
    },
  };
}
