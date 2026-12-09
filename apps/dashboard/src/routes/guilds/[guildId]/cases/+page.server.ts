import { requireGuildId, requireSession } from "#lib/server/auth.js";
import {
  caseListHref,
  loadModerationCaseList,
  parseModerationCaseFilters,
} from "#lib/server/moderation.js";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  const filters = parseModerationCaseFilters(event.url);
  const list = await loadModerationCaseList(guildId, userId, filters);
  const first = list.rows[0];
  const last = list.rows.at(-1);

  return {
    filters,
    ...list,
    newerHref:
      list.hasNewer && first
        ? caseListHref(filters, first.caseNumber, "newer")
        : null,
    olderHref:
      list.hasOlder && last
        ? caseListHref(filters, last.caseNumber, "older")
        : null,
  };
};
