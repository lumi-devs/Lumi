import { error, fail } from "@sveltejs/kit";
import {
  requireGuildForm,
  requireGuildId,
  requireSession,
} from "#lib/server/auth.js";
import {
  assignTicket,
  claimTicket,
  closeTicket,
  loadTicketDetail,
  reopenTicket,
} from "#lib/server/tickets.js";
import {
  actionResult,
  checkbox,
  formString,
  IdSchema,
  optionalText,
  parseInput,
} from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  const ticketId = event.params.ticketId ?? "";
  const ticket = await loadTicketDetail(guildId, userId, ticketId);
  if (!ticket) throw error(404, "Ticket not found in this server.");
  return { ticket };
};

export const actions: Actions = {
  close: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    if (!checkbox(data, "confirm")) {
      return fail(400, { error: "Tick the confirmation box to close the ticket." });
    }
    return actionResult(
      await closeTicket(
        guildId,
        userId,
        formString(data, "ticketId"),
        optionalText(data, "reason"),
      ),
    );
  },

  reopen: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    if (!checkbox(data, "confirm")) {
      return fail(400, {
        error: "Tick the confirmation box to reopen the ticket.",
      });
    }
    return actionResult(
      await reopenTicket(guildId, userId, formString(data, "ticketId")),
    );
  },

  assign: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(IdSchema, formString(data, "assigneeId"));
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(
      await assignTicket(
        guildId,
        userId,
        formString(data, "ticketId"),
        parsed.data,
      ),
    );
  },

  unassign: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await assignTicket(guildId, userId, formString(data, "ticketId"), null),
    );
  },

  claim: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await claimTicket(
        guildId,
        userId,
        formString(data, "ticketId"),
        formString(data, "mode") === "release",
      ),
    );
  },
};
