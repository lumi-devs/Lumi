import { requireGuildId, requireSession } from "#lib/server/auth.js";
import { loadModerationRestrictions } from "#lib/server/moderation.js";
import type { PageServerLoad } from "./$types";

const SnowflakePattern = /^\d{16,22}$/;

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  const rawUserId = (event.url.searchParams.get("userId") ?? "").trim();
  const filterUserId = SnowflakePattern.test(rawUserId) ? rawUserId : "";
  const after = event.url.searchParams.get("after");
  const list = await loadModerationRestrictions(
    guildId,
    userId,
    filterUserId,
    after,
  );

  const params = new URLSearchParams();
  if (filterUserId) params.set("userId", filterUserId);
  if (list.hasMore && list.nextCursor) params.set("after", list.nextCursor);

  return {
    filterUserId,
    ...list,
    nextHref: list.hasMore ? `?${params.toString()}` : null,
  };
};
