import { fail } from "@sveltejs/kit";
import { AppealDecisions } from "#lib/moderation.js";
import {
  requireGuildForm,
  requireGuildId,
  requireSession,
} from "#lib/server/auth.js";
import {
  type AppealDecision,
  decideModerationAppealForGuild,
  loadModerationAppeals,
} from "#lib/server/moderation.js";
import {
  actionResult,
  checkbox,
  formString,
  optionalText,
} from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

const PageHref = "?";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  const statusParam = event.url.searchParams.get("status");
  const status = statusParam === "decided" ? "decided" : "open";
  const after = event.url.searchParams.get("after");
  const list = await loadModerationAppeals(guildId, userId, {
    status,
    after,
  });

  const params = new URLSearchParams({ status });
  if (list.hasMore && list.nextCursor) params.set("after", list.nextCursor);

  return {
    ...list,
    nextHref: list.hasMore ? `${PageHref}${params.toString()}` : null,
    openHref: `${PageHref}status=open`,
    decidedHref: `${PageHref}status=decided`,
  };
};

export const actions: Actions = {
  decide: async (event) => {    const { guildId, userId, data } = await requireGuildForm(event);
    if (!checkbox(data, "confirm")) {
      return fail(400, {
        error: "Tick the confirmation box to record the decision.",
      });
    }

    const caseNumber = Number.parseInt(formString(data, "caseNumber"), 10);
    if (!Number.isInteger(caseNumber) || caseNumber < 1) {
      return fail(400, { error: "Expected a case number." });
    }
    const decision = formString(data, "decision");
    if (!(AppealDecisions as readonly string[]).includes(decision)) {
      return fail(400, { error: "Choose uphold, reduce, or revoke." });
    }

    return actionResult(
      await decideModerationAppealForGuild(
        guildId,
        userId,
        caseNumber,
        decision as AppealDecision,
        optionalText(data, "reason") ?? "",
      ),
    );
  },
};
