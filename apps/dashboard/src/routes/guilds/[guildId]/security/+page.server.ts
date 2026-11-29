import { requireGuildForm, requireGuildId } from "#lib/server/auth.js";
import {
  BackupIdSchema,
  BackupsSaveSchema,
  createVerificationToken,
  deleteSecurityBackup,
  endPanicMode,
  loadSecurityPageData,
  PanicActionSchema,
  PanicSaveSchema,
  previewSecurityBackup,
  restoreSecurityBackup,
  revokeVerificationToken,
  SecuritySaveSchema,
  saveBackupsConfig,
  savePanicConfig,
  saveSecurityConfig,
  saveVerificationConfig,
  startPanicMode,
  VerificationCreateSchema,
  VerificationSaveSchema,
} from "#lib/server/security.js";
import {
  actionResult,
  checkbox,
  formString,
  parseInput,
  splitList,
} from "#lib/server/validation.js";
import { fail } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  return loadSecurityPageData(guildId);
};

export const actions: Actions = {
  saveSecurity: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(SecuritySaveSchema, {
      logChannelId: formString(data, "logChannelId"),
      quarantineRoleId: formString(data, "quarantineRoleId"),
      trustedRoleIds: splitList(formString(data, "trustedRoleIds")),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await saveSecurityConfig(guildId, userId, parsed.data));
  },

  savePanic: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(PanicSaveSchema, {
      enabled: checkbox(data, "enabled"),
      burstLimit: formString(data, "burstLimit", "3"),
      burstWindowSeconds: formString(data, "burstWindowSeconds", "2"),
      durationMinutes: formString(data, "durationMinutes", "30"),
      notifyOwners: checkbox(data, "notifyOwners"),
      lockModCommands: checkbox(data, "lockModCommands"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await savePanicConfig(guildId, userId, parsed.data));
  },

  saveBackups: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(BackupsSaveSchema, {
      enabled: checkbox(data, "enabled"),
      intervalHours: formString(data, "intervalHours", "3"),
      keepCount: formString(data, "keepCount", "10"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await saveBackupsConfig(guildId, userId, parsed.data));
  },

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

  saveVerification: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(VerificationSaveSchema, {
      enabled: checkbox(data, "enabled"),
      verifiedRoleId: formString(data, "verifiedRoleId"),
      pendingRoleId: formString(data, "pendingRoleId"),
      timeoutMinutes: formString(data, "timeoutMinutes", "10"),
      kickOnTimeout: checkbox(data, "kickOnTimeout"),
      mode: formString(data, "mode", "emoji"),
      target: formString(data, "target", "everyone"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(
      await saveVerificationConfig(guildId, userId, parsed.data),
    );
  },

  startPanic: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(PanicActionSchema, {
      minutes: formString(data, "minutes", "30"),
      reason: formString(data, "reason"),
      lockModCommands: checkbox(data, "lockModCommands"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await startPanicMode(guildId, userId, parsed.data));
  },

  endPanic: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    return actionResult(await endPanicMode(guildId, userId));
  },

  createVerification: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(VerificationCreateSchema, {
      userId: formString(data, "userId"),
      minutes: formString(data, "minutes", "30"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(
      await createVerificationToken(guildId, userId, parsed.data),
    );
  },

  revokeVerification: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await revokeVerificationToken(guildId, userId, formString(data, "id")),
    );
  },

  deleteBackup: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await deleteSecurityBackup(guildId, userId, formString(data, "id")),
    );
  },
};
