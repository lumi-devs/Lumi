import { requireGuildId } from "#lib/server/auth.js";
import {
  loadTicketList,
  parseTicketFilters,
  ticketListHref,
} from "#lib/server/tickets.js";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const filters = parseTicketFilters(event.url);
  const list = await loadTicketList(guildId, filters);

  return {
    filters,
    ...list,
    prevHref: list.page > 1 ? ticketListHref(filters, list.page - 1) : null,
    nextHref:
      list.page < list.totalPages
        ? ticketListHref(filters, list.page + 1)
        : null,
  };
};
