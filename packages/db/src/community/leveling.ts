import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { DbContext } from "../context.js";

export interface LevelingXpDelta {
  guildId: string;
  userId: string;
  xp: number;
  messageCount: number;
  voiceMinutes: number;
  lastXpAt: Date;
}

export interface LevelingXpApplied {
  guildId: string;
  userId: string;
  totalXp: bigint;
  level: number;
}

interface RawAppliedRow {
  guildId: string;
  userId: string;
  totalXp: bigint | number | string;
  level: number | bigint;
}

export function createLevelingHelpers(ctx: DbContext) {
  const { prisma } = ctx;

  return {
    findUser: (guildId: string, userId: string) =>
      prisma.levelingUser.findUnique({
        where: { guildId_userId: { guildId, userId } },
      }),
    async applyXpBatch(
      rows: readonly LevelingXpDelta[],
    ): Promise<LevelingXpApplied[]> {
      if (rows.length === 0) return [];
      const values = Prisma.join(
        rows.map(
          (row) => Prisma.sql`(
            ${randomUUID()}, ${row.guildId}, ${row.userId},
            ${row.xp}::bigint, 0, ${row.xp}::bigint,
            ${row.voiceMinutes}, ${row.messageCount},
            ${row.lastXpAt.toISOString()}::timestamp, NOW()
          )`,
        ),
      );
      const applied = await prisma.$queryRaw<RawAppliedRow[]>(Prisma.sql`
        INSERT INTO "leveling_users" (
          "id", "guild_id", "user_id", "xp", "level", "total_xp",
          "voice_minutes", "message_count", "last_xp_at", "updated_at"
        )
        VALUES ${values}
        ON CONFLICT ("guild_id", "user_id") DO UPDATE SET
          "xp" = "leveling_users"."xp" + EXCLUDED."xp",
          "total_xp" = "leveling_users"."total_xp" + EXCLUDED."total_xp",
          "voice_minutes" =
            "leveling_users"."voice_minutes" + EXCLUDED."voice_minutes",
          "message_count" =
            "leveling_users"."message_count" + EXCLUDED."message_count",
          "last_xp_at" = EXCLUDED."last_xp_at",
          "updated_at" = NOW()
        RETURNING "guild_id" AS "guildId", "user_id" AS "userId",
                  "total_xp" AS "totalXp", "level"
      `);
      return applied.map((row) => ({
        guildId: row.guildId,
        userId: row.userId,
        totalXp: BigInt(row.totalXp),
        level: Number(row.level),
      }));
    },
    async setLevel(guildId: string, userId: string, level: number) {
      const user = await prisma.levelingUser.update({
        where: { guildId_userId: { guildId, userId } },
        data: { level },
      });
      return user;
    },
    async advanceLevel(
      guildId: string,
      userId: string,
      level: number,
    ): Promise<boolean> {
      const result = await prisma.levelingUser.updateMany({
        where: { guildId, userId, level: { lt: level } },
        data: { level },
      });
      return result.count > 0;
    },
    count: (guildId: string) =>
      prisma.levelingUser.count({ where: { guildId } }),
    rank: (guildId: string, totalXp: bigint) =>
      prisma.levelingUser.count({
        where: { guildId, totalXp: { gt: totalXp } },
      }),
    leaderboard: (
      guildId: string,
      orderBy: "xp" | "voiceMinutes",
      take: number,
      skip: number,
    ) =>
      prisma.levelingUser.findMany({
        where: { guildId },
        orderBy: { [orderBy]: "desc" },
        take,
        skip,
      }),
    async deleteUser(guildId: string, userId: string) {
      const result = await prisma.levelingUser.deleteMany({
        where: { guildId, userId },
      });
      return result.count;
    },
  };
}
