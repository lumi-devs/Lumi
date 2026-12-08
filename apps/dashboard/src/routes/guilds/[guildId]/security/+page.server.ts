import { fail } from "@sveltejs/kit";
import { requireGuildForm, requireGuildId } from "#lib/server/auth.js";
import {
  BackupIdSchema,
  deleteSecurityBackup,
  endPanicMode,
  loadSecurityPageData,
  PanicActionSchema,
  previewSecurityBackup,
  restoreSecurityBackup,
  startPanicMode,
} from "#lib/server/security.js";
import {
  actionResult,
  formString,
  parseInput,
} from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  return loadSecurityPageData(guildId);
};

export const actions: Actions = {
  previewBackup: async (event) => {
    const { guildId, data } = await requireGuildForm(event);
    const parsed = parseInput(BackupIdSchema, formString(data, "id"));
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await previewSecurityBackup(guildId, parsed.data));
  },

  restoreBackup: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(BackupIdSchema, formString(data, "id"));
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(
      await restoreSecurityBackup(guildId, userId, parsed.data),
    );
  },

  cancelRestore: async (event) => {
    await requireGuildForm(event);
    return { success: "Restore rejected. Nothing was changed." };
  },

  startPanic: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(PanicActionSchema, {
      minutes: formString(data, "minutes", "30"),
      reason: formString(data, "reason"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await startPanicMode(guildId, userId, parsed.data));
  },

  endPanic: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    return actionResult(await endPanicMode(guildId, userId));
  },

  deleteBackup: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await deleteSecurityBackup(guildId, userId, formString(data, "id")),
    );
  },
};
