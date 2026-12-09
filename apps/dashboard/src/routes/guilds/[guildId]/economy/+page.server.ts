import { randomUUID } from "node:crypto";
import { fail } from "@sveltejs/kit";
import {
  requireGuildForm,
  requireGuildId,
  requireSession,
} from "#lib/server/auth.js";
import {
  adjustEconomyBalanceForGuild,
  EconomyAdjustSchema,
  loadEconomyPage,
} from "#lib/server/economy.js";
import {
  actionResult,
  checkbox,
  formString,
  parseInput,
} from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

function pageParam(url: URL): number {
  const page = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
  return Number.isInteger(page) && page >= 1 ? Math.min(page, 100) : 1;
}

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  const data = await loadEconomyPage(guildId, userId, pageParam(event.url));
  return { ...data, operationId: randomUUID() };
};

export const actions: Actions = {
  adjust: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    if (!checkbox(data, "confirm")) {
      return fail(400, {
        error: "Tick the confirmation box to apply a balance change.",
      });
    }

    const parsed = parseInput(EconomyAdjustSchema, {
      targetId: formString(data, "targetId"),
      action: formString(data, "action", "add"),
      amount: formString(data, "amount"),
      reason: formString(data, "reason"),
      operationId: formString(data, "operationId"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });

    return actionResult(
      await adjustEconomyBalanceForGuild(guildId, userId, parsed.data),
    );
  },
};
