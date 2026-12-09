import { type ModerationCase, Prisma } from "@prisma/client";
import type { DbContext } from "../context.js";

export const ModerationCaseTypes = {
  ban: "BAN",
  unban: "UNBAN",
  kick: "KICK",
  timeout: "TIMEOUT",
  warn: "WARN",
  note: "NOTE",
  softban: "SOFTBAN",
  quarantine: "QUARANTINE",
  unquarantine: "UNQUARANTINE",
  voice: "VOICE_MUTE",
  unvoice: "UNVOICE_MUTE",
} as const;

export type ModerationCaseKind = keyof typeof ModerationCaseTypes;

export function moderationCaseType(kind: ModerationCaseKind): string {
  return ModerationCaseTypes[kind];
}

export interface ModerationCaseInput {
  guildId: string;
  kind: ModerationCaseKind;
  targetId: string;
  moderatorId: string;
  reason?: string | null;
  messageId?: string | null;
  channelId?: string | null;
  metadata?: Prisma.InputJsonValue;
  duration?: number | null;
  expiresAt?: Date | null;
  active?: boolean;
}

export interface ModerationCaseUpdate {
  reason?: string | null;
  messageId?: string | null;
  channelId?: string | null;
  metadata?: Prisma.InputJsonValue;
  duration?: number | null;
  expiresAt?: Date | null;
  active?: boolean;
}

export const AnonymisedUserId = "000000000000000000";

const MaxCaseNumberAttempts = 5;

/** Archived cases live in `metadata.archived`; there is no dedicated column. */
export type ModerationArchivedFilter = "exclude" | "include" | "only";

export interface ModerationGuildCaseFilters {
  targetId?: string;
  moderatorId?: string;
  /** Case type such as `ban`, `warn`, or `restrict_attachments`. */
  type?: string;
  active?: boolean;
  archived?: ModerationArchivedFilter;
  createdAfter?: Date;
  createdBefore?: Date;
}

export interface ModerationGuildCaseQuery extends ModerationGuildCaseFilters {
  /** Case number to start after. With `older`, returns lower case numbers. */
  cursor?: number;
  direction?: "older" | "newer";
  limit?: number;
}

export interface ModerationGuildCasePage {
  readonly rows: ModerationCase[];
  readonly hasMore: boolean;
  /** Boundary case number for the next page in the requested direction. */
  readonly nextCursor: number | null;
}

export const MaxModerationGuildCaseLimit = 100;
export const DefaultModerationGuildCaseLimit = 25;

function guildCaseWhere(
  guildId: string,
  filters: ModerationGuildCaseFilters,
): Prisma.ModerationCaseWhereInput {
  const archived =
    filters.archived === "only"
      ? { metadata: { path: ["archived"], equals: true } }
      : filters.archived === "exclude"
        ? {
            OR: [
              { metadata: { path: ["archived"], not: true } },
              {
                metadata: {
                  path: ["archived"],
                  equals: Prisma.AnyNull,
                },
              },
            ],
          }
        : {};

  return {
    guildId,
    ...(filters.targetId ? { targetId: filters.targetId } : {}),
    ...(filters.moderatorId ? { moderatorId: filters.moderatorId } : {}),
    ...(filters.type
      ? { type: filters.type.toUpperCase() }
      : {}),
    ...(filters.active !== undefined ? { active: filters.active } : {}),
    ...(filters.createdAfter || filters.createdBefore
      ? {
          createdAt: {
            ...(filters.createdAfter ? { gte: filters.createdAfter } : {}),
            ...(filters.createdBefore ? { lte: filters.createdBefore } : {}),
          },
        }
      : {}),
    ...archived,
  };
}

function normalizeGuildCaseLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DefaultModerationGuildCaseLimit;
  }
  return Math.min(
    MaxModerationGuildCaseLimit,
    Math.max(1, Math.trunc(limit)),
  );
}

export function createModerationHelpers(ctx: DbContext) {
  const { prisma } = ctx;

  async function nextCaseNumber(guildId: string): Promise<number> {
    const latest = await prisma.moderationCase.findFirst({
      where: { guildId },
      orderBy: { caseNumber: "desc" },
      select: { caseNumber: true },
    });
    return (latest?.caseNumber ?? 0) + 1;
  }

  return {
    async create(input: ModerationCaseInput) {
      for (let attempt = 0; attempt < MaxCaseNumberAttempts; attempt++) {
        const caseNumber = await nextCaseNumber(input.guildId);
        try {
          return await prisma.moderationCase.create({
            data: {
              guildId: input.guildId,
              caseNumber,
              type: moderationCaseType(input.kind),
              targetId: input.targetId,
              moderatorId: input.moderatorId,
              reason: input.reason ?? null,
              messageId: input.messageId ?? null,
              channelId: input.channelId ?? null,
              metadata: input.metadata,
              duration: input.duration ?? null,
              expiresAt: input.expiresAt ?? null,
              active: input.active ?? true,
            },
          });
        } catch (error) {
          const conflict =
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === "P2002";
          if (!conflict || attempt === MaxCaseNumberAttempts - 1) throw error;
        }
      }
      throw new Error("Failed to allocate a moderation case number");
    },
    amend: async (
      guildId: string,
      caseNumber: number,
      patch: ModerationCaseUpdate,
    ) => {
      const existing = await prisma.moderationCase.findFirst({
        where: { guildId, caseNumber },
        select: { id: true },
      });
      if (!existing) return null;
      return prisma.moderationCase.update({
        where: { id: existing.id },
        data: patch,
      });
    },
    findByNumber: (guildId: string, caseNumber: number) =>
      prisma.moderationCase.findFirst({
        where: { guildId, caseNumber },
      }),
    findActive: (guildId: string, kind: ModerationCaseKind, targetId: string) =>
      prisma.moderationCase.findFirst({
        where: {
          guildId,
          type: moderationCaseType(kind),
          targetId,
          active: true,
        },
        orderBy: { createdAt: "desc" },
      }),
    close: (id: string) =>
      prisma.moderationCase.update({
        where: { id },
        data: { active: false },
      }),
    closeExpiredTimeouts: (now: Date) =>
      prisma.moderationCase.updateMany({
        where: {
          type: moderationCaseType("timeout"),
          active: true,
          expiresAt: { lte: now },
        },
        data: { active: false },
      }),
    countForTarget: (guildId: string, targetId: string) =>
      prisma.moderationCase.count({
        where: { guildId, targetId },
      }),
    countActive: (
      guildId: string,
      kind: ModerationCaseKind,
      targetId: string,
    ) =>
      prisma.moderationCase.count({
        where: {
          guildId,
          targetId,
          type: moderationCaseType(kind),
          active: true,
        },
      }),
    listForTarget: (
      guildId: string,
      targetId: string,
      skip: number,
      take: number,
    ) =>
      prisma.moderationCase.findMany({
        where: { guildId, targetId },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    /**
     * One bounded, keyset-paginated page of guild cases. Ordering is by case
     * number, which is unique inside a guild and backed by the
     * `(guild_id, target_id, type, active)` index for filtered reads.
     */
    async listForGuild(
      guildId: string,
      filters: ModerationGuildCaseFilters = {},
      options: Pick<ModerationGuildCaseQuery, "cursor" | "direction" | "limit"> = {},
    ): Promise<ModerationGuildCasePage> {
      const limit = normalizeGuildCaseLimit(options.limit);
      const direction = options.direction === "newer" ? "newer" : "older";
      const where = guildCaseWhere(guildId, filters);
      if (options.cursor !== undefined) {
        where.caseNumber =
          direction === "newer"
            ? { gt: options.cursor }
            : { lt: options.cursor };
      }

      const rows = await prisma.moderationCase.findMany({
        where,
        orderBy: { caseNumber: direction === "newer" ? "asc" : "desc" },
        take: limit + 1,
      });
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = page.at(-1)?.caseNumber ?? null;
      return {
        rows: direction === "newer" ? page.reverse() : page,
        hasMore,
        nextCursor,
      };
    },
    countForGuild: (
      guildId: string,
      filters: ModerationGuildCaseFilters = {},
    ) =>
      prisma.moderationCase.count({
        where: guildCaseWhere(guildId, filters),
      }),
    async exportForUser(guildId: string, userId: string) {
      const cases = await prisma.moderationCase.findMany({
        where: { guildId, targetId: userId },
        orderBy: { caseNumber: "asc" },
      });
      return {
        guildId,
        userId,
        cases,
        notes: cases.filter((entry) => entry.type === "NOTE"),
      };
    },
    async anonymiseUser(guildId: string, userId: string) {
      const [asTarget, asModerator] = await Promise.all([
        prisma.moderationCase.updateMany({
          where: { guildId, targetId: userId },
          data: {
            targetId: AnonymisedUserId,
            reason: null,
            metadata: Prisma.DbNull,
          },
        }),
        prisma.moderationCase.updateMany({
          where: { guildId, moderatorId: userId },
          data: {
            moderatorId: AnonymisedUserId,
          },
        }),
      ]);
      return asTarget.count + asModerator.count;
    },
  };
}
