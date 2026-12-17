import type { ModuleServices } from "@lumi/module-kit";
import type { Guild } from "discord.js";
import { leaderboardPage } from "../../shared/leaderboard.js";
import { LeaderboardCachePrefix } from "./constants.js";

export const LeaderboardPerPage = 10;
export const LeaderboardCacheTtlMs = 15_000;

export interface LeaderboardEntry {
  userId: string;
  balance: bigint;
}

interface CachedLeaderboardEntry {
  userId: string;
  balance: string;
}

export interface LeaderboardPage {
  page: number;
  totalPages: number;
  total: number;
  offset: number;
  rows: LeaderboardEntry[];
}

/** Drops rows whose guild member is a bot account. */
export function excludeBotEntries<T extends { userId: string }>(
  entries: readonly T[],
  isBot: (userId: string) => boolean,
): T[] {
  return entries.filter((entry) => !isBot(entry.userId));
}

/** Slices one page from a bounded in-memory leaderboard. */
export function paginateLeaderboard<T>(
  entries: readonly T[],
  requestedPage: number,
  perPage: number = LeaderboardPerPage,
): {
  page: number;
  totalPages: number;
  offset: number;
  rows: T[];
} {
  const { page, totalPages, offset } = leaderboardPage(
    requestedPage,
    entries.length,
    perPage,
  );
  return {
    page,
    totalPages,
    offset,
    rows: entries.slice(offset, offset + perPage),
  };
}

const memberIsBot = (guild: Guild, userId: string): boolean =>
  guild.members.cache.get(userId)?.user.bot === true;

/**
 * Reads one leaderboard page with a short cache. Bot accounts are filtered
 * before the page is cached, and the scan is bounded so a guild where bots hold
 * the top balances cannot make the command unbounded.
 */
export async function loadLeaderboardPage(
  services: ModuleServices,
  guild: Guild,
  requestedPage: number,
): Promise<LeaderboardPage> {
  const total = await services.db.economy.count(guild.id);
  const { page, totalPages, offset } = leaderboardPage(
    requestedPage,
    total,
    LeaderboardPerPage,
  );
  const key = `${LeaderboardCachePrefix}:${guild.id}:${page}:${LeaderboardPerPage}`;
  const cache = services.db.cache;

  const load = async (): Promise<CachedLeaderboardEntry[]> => {
    const rows: CachedLeaderboardEntry[] = [];
    let skip = offset;
    let scanned = 0;
    const scanLimit = LeaderboardPerPage * 3;

    while (rows.length < LeaderboardPerPage && scanned < scanLimit) {
      const batch = (await services.db.economy.leaderboard(
        guild.id,
        LeaderboardPerPage,
        skip,
      )) as Array<{ userId: string; balance: bigint }>;
      if (batch.length === 0) break;
      scanned += batch.length;
      skip += batch.length;
      for (const row of excludeBotEntries(batch, (userId) =>
        memberIsBot(guild, userId),
      )) {
        rows.push({ userId: row.userId, balance: row.balance.toString() });
      }
      if (batch.length < LeaderboardPerPage) break;
    }
    return rows;
  };

  let cached: CachedLeaderboardEntry[] | null = null;
  try {
    cached = await cache.getOrLoad(key, LeaderboardCacheTtlMs, load);
  } catch {
    cached = null;
  }
  const serialized = cached ?? (await load());

  return {
    page,
    totalPages,
    total,
    offset,
    rows: serialized.map((row) => ({
      userId: row.userId,
      balance: BigInt(row.balance),
    })),
  };
}
