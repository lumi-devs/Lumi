import { type CardAccent, type CardReply, paginatedCard } from "@lumi/ui";
import type { Guild } from "discord.js";

export function leaderboardPage(
  requestedPage: number,
  totalEntries: number,
  perPage: number,
): { page: number; totalPages: number; offset: number } {
  const totalPages = Math.max(1, Math.ceil(totalEntries / perPage));
  const page = Math.min(Math.max(1, Math.trunc(requestedPage) || 1), totalPages);
  return { page, totalPages, offset: (page - 1) * perPage };
}

export async function resolveLeaderboardNames(
  guild: Guild,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const missing: string[] = [];

  for (const userId of userIds) {
    const member = guild.members.cache.get(userId);
    if (member) names.set(userId, member.user.tag);
    else missing.push(userId);
  }
  if (missing.length === 0) return names;

  const fetched = await guild.members
    .fetch({ user: missing })
    .catch(() => null);
  if (fetched) {
    for (const member of fetched.values()) {
      names.set(member.id, member.user.tag);
    }
  }

  const left = missing.filter((userId) => !names.has(userId));
  if (left.length === 0) return names;
  const users = await Promise.all(
    left.map((userId) => guild.client.users.fetch(userId).catch(() => null)),
  );
  for (const user of users) {
    if (user) names.set(user.id, user.tag);
  }
  return names;
}

export interface LeaderboardCardInput {
  title: string;
  subtitle?: string | undefined;
  accent: CardAccent;
  lines: string[];
  page: number;
  totalPages: number;
  total: number;
  customIdPrefix: string;
}

export function buildLeaderboardCard(
  input: LeaderboardCardInput,
): CardReply {
  return paginatedCard(input.title, input.lines, {
    page: input.page - 1,
    totalPages: input.totalPages,
    pageCustomId: input.customIdPrefix,
    accent: input.accent,
    footer: `${input.total} ${input.total === 1 ? "entry" : "entries"}`,
  });
}

export function parseLeaderboardButton(
  customId: string,
  prefix: string,
): { action: "prev" | "next"; page: number } | null {
  if (!customId.startsWith(`${prefix}:`)) return null;
  const parts = customId.slice(prefix.length + 1).split(":");
  const action = parts[0];
  if (action !== "prev" && action !== "next") return null;
  const page = Number.parseInt(parts[1] ?? "", 10);
  if (!Number.isFinite(page)) return null;
  return { action, page };
}
