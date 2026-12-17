import type { Prisma } from "@prisma/client";
import type { DbContext } from "../context.js";

export function createSecurityHelpers(ctx: DbContext) {
  const model = ctx.prisma.securityBackup;

  return {
    async createBackup(args: {
      guildId: string;
      reason: string;
      data: unknown;
    }) {
      return model.create({
        data: {
          guildId: args.guildId,
          reason: args.reason,
          data: args.data as Prisma.InputJsonValue,
        },
      });
    },
    async latestBackup(guildId: string) {
      return model.findFirst({
        where: { guildId },
        orderBy: { createdAt: "desc" },
      });
    },
    async backupById(guildId: string, backupId: string) {
      return model.findFirst({
        where: { id: backupId, guildId },
      });
    },
    async listBackups(guildId: string, take = 10) {
      return model.findMany({
        where: { guildId },
        orderBy: { createdAt: "desc" },
        take,
      });
    },
    async deleteBackup(guildId: string, backupId: string) {
      const { count } = await model.deleteMany({
        where: { id: backupId, guildId },
      });
      return count;
    },
    async pruneBackups(guildId: string, keepCount: number) {
      const limit = Math.max(0, Math.floor(keepCount));
      return ctx.prisma.$transaction(async (tx) => {
        const keep = await tx.securityBackup.findMany({
          where: { guildId },
          orderBy: { createdAt: "desc" },
          take: limit,
          select: { id: true },
        });
        const result = await tx.securityBackup.deleteMany({
          where: { guildId, id: { notIn: keep.map((entry) => entry.id) } },
        });
        return result.count;
      });
    },
  };
}
