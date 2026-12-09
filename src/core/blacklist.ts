import type { DatabaseServices } from "@lumi/db";
import { TTL } from "@lumi/module-kit";
import type { PrismaClient } from "@prisma/client";

function guildKey(guildId: string): string {
  return `blocked:guild:${guildId}`;
}

function userKey(userId: string): string {
  return `blocked:user:${userId}`;
}

async function loadGuildBlocked(
  prisma: PrismaClient,
  guildId: string,
): Promise<boolean> {
  return Boolean(
    await prisma.guildBlacklist.findUnique({ where: { guildId } }),
  );
}

async function loadUserBlocked(
  prisma: PrismaClient,
  userId: string,
): Promise<boolean> {
  return Boolean(await prisma.userBlacklist.findUnique({ where: { userId } }));
}

export async function isGuildBlacklisted(
  prisma: PrismaClient,
  cache: DatabaseServices["cache"],
  guildId: string | null | undefined,
): Promise<boolean> {
  if (!guildId) return false;
  return Boolean(
    await cache.getOrLoad(guildKey(guildId), TTL.blacklist, () =>
      loadGuildBlocked(prisma, guildId),
    ),
  );
}

export async function isBlocked(
  prisma: PrismaClient,
  cache: DatabaseServices["cache"],
  guildId: string | null | undefined,
  userId: string,
): Promise<boolean> {
  const [userBlocked, guildBlocked] = await Promise.all([
    cache.getOrLoad(userKey(userId), TTL.blacklist, () =>
      loadUserBlocked(prisma, userId),
    ),
    guildId
      ? cache.getOrLoad(guildKey(guildId), TTL.blacklist, () =>
          loadGuildBlocked(prisma, guildId),
        )
      : false,
  ]);
  return Boolean(userBlocked) || Boolean(guildBlocked);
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
  cache: DatabaseServices["cache"],
  userId: string,
  reason: string | null | undefined,
): Promise<void> {
  await prisma.userBlacklist.upsert({
    where: { userId },
    update: { reason },
    create: { userId, reason },
  });
  await cache.del(userKey(userId));
}

export async function clearUserBlacklisted(
  prisma: PrismaClient,
  cache: DatabaseServices["cache"],
  userId: string,
): Promise<void> {
  await prisma.userBlacklist.deleteMany({ where: { userId } });
  await cache.del(userKey(userId));
}
