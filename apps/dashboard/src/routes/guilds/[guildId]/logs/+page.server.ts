import {
  requireGuildForm,
  requireGuildId,
  requireSession,
} from "#lib/server/auth.js";
import {
  loadLoggingPage,
  parseLoggingForm,
  saveLoggingForm,
} from "#lib/server/logging.js";
import { actionResult } from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  return loadLoggingPage(guildId, userId);
};

export const actions: Actions = {
  save: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await saveLoggingForm(guildId, userId, parseLoggingForm(data)),
    );
  },
};
