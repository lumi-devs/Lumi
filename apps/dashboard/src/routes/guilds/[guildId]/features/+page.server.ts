import { fail } from "@sveltejs/kit";
import { requireGuildForm, requireGuildId } from "#lib/server/auth.js";
import {
  addRoleMenuOption,
  createTicketPanel,
  deleteRoleMenu,
  deleteRoleMenuOption,
  deleteTicketCategory,
  deleteTicketPanel,
  loadFeaturesPageData,
  parseCategoryQuestions,
  postRoleMenuToChannel,
  RoleMenuGroupSchema,
  RoleMenuOptionSchema,
  refreshRoleMenuCopies,
  saveRoleMenu,
  saveTicketCategory,
  TicketCategorySchema,
  TicketPanelSchema,
} from "#lib/server/features.js";
import { claimTicket, closeTicket } from "#lib/server/tickets.js";
import {
  actionResult,
  checkbox,
  formString,
  IdSchema,
  optionalText,
  parseInput,
  splitList,
} from "#lib/server/validation.js";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  return loadFeaturesPageData(guildId);
};

export const actions: Actions = {
  saveMenu: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(RoleMenuGroupSchema, {
      id: optionalText(data, "id") ?? undefined,
      name: formString(data, "name"),
      description: formString(data, "description"),
      mode: formString(data, "mode", "multiple"),
      requireOne: checkbox(data, "requireOne"),
      autoToggle: checkbox(data, "autoToggle"),
      maxSelections: formString(data, "maxSelections"),
      tempDurationSeconds: formString(data, "tempDurationSeconds"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await saveRoleMenu(guildId, userId, parsed.data));
  },

  deleteMenu: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await deleteRoleMenu(guildId, userId, formString(data, "id")),
    );
  },

  addOption: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(RoleMenuOptionSchema, {
      groupId: formString(data, "groupId"),
      roleId: formString(data, "roleId"),
      label: formString(data, "label"),
      emoji: formString(data, "emoji"),
      description: formString(data, "description"),
      position: formString(data, "position", "0"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await addRoleMenuOption(guildId, userId, parsed.data));
  },

  deleteOption: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await deleteRoleMenuOption(
        guildId,
        userId,
        formString(data, "groupId"),
        formString(data, "optionId"),
      ),
    );
  },

  postMenu: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(
      IdSchema,
      formString(data, "channelId"),
    );
    if (!parsed.ok) return fail(400, { error: parsed.message });
    const style = formString(data, "style", "buttons") === "select"
      ? "select"
      : "buttons";
    return actionResult(
      await postRoleMenuToChannel(guildId, userId, {
        menuId: formString(data, "menuId"),
        channelId: parsed.data,
        style,
      }),
    );
  },

  refreshMenu: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await refreshRoleMenuCopies(guildId, userId, formString(data, "menuId")),
    );
  },

  saveCategory: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsedQuestions = parseCategoryQuestions(
      formString(data, "questions"),
    );
    if (!parsedQuestions.ok) {
      return fail(parsedQuestions.status, { error: parsedQuestions.error });
    }

    const parsed = parseInput(TicketCategorySchema, {
      id: optionalText(data, "id") ?? undefined,
      name: formString(data, "name"),
      emoji: formString(data, "emoji"),
      description: formString(data, "description"),
      staffRoleIds: splitList(formString(data, "staffRoleIds")),
      pingRoleIds: splitList(formString(data, "pingRoleIds")),
      requiredRoleIds: splitList(formString(data, "requiredRoleIds")),
      questions: parsedQuestions.questions,
      namingTemplate: formString(data, "namingTemplate", "ticket-{user}"),
      defaultPriority: formString(data, "defaultPriority", "normal"),
      openingMessage: formString(data, "openingMessage"),
      cooldownSeconds: formString(data, "cooldownSeconds", "0"),
      memberLimit: formString(data, "memberLimit", "0"),
      totalLimit: formString(data, "totalLimit", "0"),
      claimingEnabled: checkbox(data, "claimingEnabled"),
      feedbackEnabled: checkbox(data, "feedbackEnabled"),
      position: formString(data, "position", "0"),
      enabled: checkbox(data, "enabled"),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await saveTicketCategory(guildId, userId, parsed.data));
  },

  deleteCategory: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await deleteTicketCategory(guildId, userId, formString(data, "id")),
    );
  },

  savePanel: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const parsed = parseInput(TicketPanelSchema, {
      channelId: formString(data, "channelId"),
      title: formString(data, "title"),
      description: formString(data, "description"),
      categoryIds: splitList(formString(data, "categoryIds")),
    });
    if (!parsed.ok) return fail(400, { error: parsed.message });
    return actionResult(await createTicketPanel(guildId, userId, parsed.data));
  },

  deletePanel: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await deleteTicketPanel(guildId, userId, formString(data, "id")),
    );
  },

  closeTicket: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    return actionResult(
      await closeTicket(
        guildId,
        userId,
        formString(data, "ticketId"),
        optionalText(data, "reason"),
      ),
    );
  },

  claimTicket: async (event) => {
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
