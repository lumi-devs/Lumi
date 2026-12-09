import { requireGuildId, requireSession } from "#lib/server/auth.js";
import { loadModerationReconciliation } from "#lib/server/moderation.js";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  return loadModerationReconciliation(guildId, userId);
};
