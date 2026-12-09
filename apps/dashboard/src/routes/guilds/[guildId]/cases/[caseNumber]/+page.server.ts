import { error, fail } from "@sveltejs/kit";
import {
  requireGuildForm,
  requireGuildId,
  requireSession,
} from "#lib/server/auth.js";
import {
  loadModerationCaseDetail,
  setModerationCaseArchived,
} from "#lib/server/moderation.js";
import { actionResult, checkbox } from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

function caseNumberParam(raw: string | undefined): number | null {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  const caseNumber = caseNumberParam(event.params.caseNumber);
  if (caseNumber === null) throw error(404, "Case not found.");

  const result = await loadModerationCaseDetail(guildId, userId, caseNumber);
  if (!result.detail) {
    throw error(404, result.error ?? "Case not found in this server.");
  }
  return { detail: result.detail };
};

export const actions: Actions = {
  archive: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const caseNumber = caseNumberParam(event.params.caseNumber);
    if (caseNumber === null) throw error(404, "Case not found.");
    if (!checkbox(data, "confirm")) {
      return fail(400, { error: "Tick the confirmation box to archive the case." });
    }
    return actionResult(
      await setModerationCaseArchived(guildId, userId, caseNumber, true),
    );
  },

  unarchive: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const caseNumber = caseNumberParam(event.params.caseNumber);
    if (caseNumber === null) throw error(404, "Case not found.");
    if (!checkbox(data, "confirm")) {
      return fail(400, {
        error: "Tick the confirmation box to unarchive the case.",
      });
    }
    return actionResult(
      await setModerationCaseArchived(guildId, userId, caseNumber, false),
    );
  },
};
