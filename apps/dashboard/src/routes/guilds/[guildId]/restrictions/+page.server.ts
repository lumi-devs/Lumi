import { requireGuildId, requireSession } from "#lib/server/auth.js";
import { loadModerationRestrictions } from "#lib/server/moderation.js";
import { IdSchema } from "#lib/server/validation.js";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  const rawUserId = (event.url.searchParams.get("userId") ?? "").trim();
  const parsedUserId = IdSchema.safeParse(rawUserId);
  const filterUserId = parsedUserId.success ? parsedUserId.data : "";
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
