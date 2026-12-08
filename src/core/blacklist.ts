import type { DatabaseServices } from "@lumi/db";
import { TTL } from "@lumi/module-kit";
import type { PrismaClient } from "@prisma/client";

function guildKey(guildId: string): string {
  return `blocked:${guildId}`;
}

function pressKey(guildId: string | null, userId: string): string {
  return `blocked:${guildId ?? "-"}:${userId}`;
}

async function loadGuildBlocked(
  prisma: PrismaClient,
  guildId: string,
): Promise<boolean> {
  return Boolean(
    await prisma.guildBlacklist.findUnique({ where: { guildId } }),
  );
}

/** Guild-level block, used where there is no acting user (guild join). */
export async function isGuildBlacklisted(
  prisma: PrismaClient,
  cache: DatabaseServices["cache"],
  guildId: string | null | undefined,
): Promise<boolean> {
  if (!guildId) return false;
  return (await cache.getOrLoad(guildKey(guildId), TTL.blacklist, () =>
    loadGuildBlocked(prisma, guildId),
  )) as boolean;
}

/**
 * One lookup per interaction for both block dimensions. Guild block changes
 * reach cached entries within `TTL.blacklist`; user block changes likewise.
 */
export async function isBlocked(
  prisma: PrismaClient,
  cache: DatabaseServices["cache"],
  guildId: string | null | undefined,
  userId: string,
): Promise<boolean> {
  const blocked = await cache.getOrLoad(
    pressKey(guildId ?? null, userId),
    TTL.blacklist,
    async () => {
      const [user, guild] = await Promise.all([
        prisma.userBlacklist.findUnique({ where: { userId } }),
        guildId ? loadGuildBlocked(prisma, guildId) : false,
      ]);
      return Boolean(user) || guild;
    },
  );
  return Boolean(blocked);
}

export async function setGuildBlacklisted(
  prisma: PrismaClient,
  cache: DatabaseServices["cache"],
  guildId: string,
  reason: string | null | undefined,
): Promise<void> {
  await prisma.guildBlacklist.upsert({
    where: { guildId },
    update: { reason },
    create: { guildId, reason },
  });
  await cache.del(guildKey(guildId));
}

export async function clearGuildBlacklisted(
  prisma: PrismaClient,
  cache: DatabaseServices["cache"],
  guildId: string,
): Promise<void> {
  await prisma.guildBlacklist.deleteMany({ where: { guildId } });
  await cache.del(guildKey(guildId));
}

export async function setUserBlacklisted(
  prisma: PrismaClient,
  userId: string,
  reason: string | null | undefined,
): Promise<void> {
  await prisma.userBlacklist.upsert({
    where: { userId },
    update: { reason },
    create: { userId, reason },
  });
}

export async function clearUserBlacklisted(
  prisma: PrismaClient,
  userId: string,
): Promise<void> {
  await prisma.userBlacklist.deleteMany({ where: { userId } });
}
