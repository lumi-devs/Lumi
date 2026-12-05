import { logger } from "@lumi/foundation";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { recordAudit } from "./audit.js";
import { verifyGuildTargets } from "./guildTargets.js";
import { getPrisma } from "./prisma.js";
import { isPrismaCode } from "./prismaErrors.js";
import { fetchPermitNodes, invalidateGuildConfig } from "./rpc.js";
import { ensureGuild } from "./settings.js";
import { type DomainResult, IdSchema, splitList } from "./validation.js";

const OptionalInt = (min: number, max: number) =>
  z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : Number(value)))
    .refine(
      (value) =>
        value === null ||
        (Number.isInteger(value) && value >= min && value <= max),
      { message: `Expected an integer between ${min} and ${max}, or empty.` },
    );

export const RoleMenuGroupSchema = z.object({
  id: z.string().trim().max(64).optional(),
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(500),
  mode: z.enum(["multiple", "single"]),
  requireOne: z.boolean(),
  autoToggle: z.boolean(),
  maxSelections: OptionalInt(1, 50),
  tempDurationSeconds: OptionalInt(0, 31_536_000),
});

export const RoleMenuOptionSchema = z.object({
  groupId: z.string().trim().min(1).max(64),
  roleId: IdSchema,
  label: z.string().trim().min(1).max(80),
  emoji: z.string().trim().max(32),
  description: z.string().trim().max(200),
  position: z.coerce.number().int().min(0).max(10_000),
});

const QuestionBaseSchema = z.object({
  label: z.string().trim().min(1).max(45),
  placeholder: z.string().trim().max(100).optional(),
  required: z.boolean().default(false),
});

const TextQuestionSchema = QuestionBaseSchema.extend({
  type: z.literal("text").default("text"),
  style: z.enum(["short", "long"]).default("short"),
  maxLength: z.number().int().min(1).max(1024).optional(),
}).strict();

const MenuOptionSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    description: z.string().trim().max(100).optional(),
    value: z.string().trim().max(100).optional(),
  })
  .strict();

const MenuQuestionSchema = QuestionBaseSchema.extend({
  type: z.literal("menu"),
  minValues: z.number().int().min(1).max(25).default(1),
  maxValues: z.number().int().min(1).max(25).default(1),
  options: z.array(MenuOptionSchema).min(1).max(25),
})
  .strict()
  .superRefine((question, ctx) => {
    if (question.maxValues < question.minValues) {
      ctx.addIssue({
        code: "custom",
        path: ["maxValues"],
        message: "maxValues must be greater than or equal to minValues.",
      });
    }
  });

const QuestionSchema = z.union([MenuQuestionSchema, TextQuestionSchema]);

export const TicketCategorySchema = z.object({
  id: z.string().trim().max(64).optional(),
  name: z.string().trim().min(1).max(64),
  emoji: z.string().trim().max(32),
  description: z.string().trim().max(500),
  staffRoleIds: z.array(IdSchema).max(50),
  pingRoleIds: z.array(IdSchema).max(50),
  requiredRoleIds: z.array(IdSchema).max(50),
  questions: z.array(QuestionSchema).max(5),
  namingTemplate: z.string().trim().min(1).max(100),
  defaultPriority: z.enum(["low", "normal", "high", "urgent"]),
  openingMessage: z.string().trim().max(2000),
  cooldownSeconds: z.coerce.number().int().min(0).max(86_400),
  memberLimit: z.coerce.number().int().min(0).max(25),
  totalLimit: z.coerce.number().int().min(0).max(500),
  claimingEnabled: z.boolean(),
  feedbackEnabled: z.boolean(),
  position: z.coerce.number().int().min(0).max(10_000),
  enabled: z.boolean(),
});

export const TicketPanelSchema = z.object({
  channelId: IdSchema,
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000),
  categoryIds: z.array(z.string().min(1).max(64)).max(50),
});

/** Parses ticket category questions from either a JSON array or a line/comma-separated list. */
export function parseCategoryQuestions(
  rawQuestions: string,
): DomainResult<{ questions: unknown[] }> {
  if (rawQuestions.length > 50_000) {
    return { ok: false, status: 400, error: "Questions input is too long." };
  }
  if (rawQuestions.trim().startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(rawQuestions);
      if (!Array.isArray(parsed)) {
        return {
          ok: false,
          status: 400,
          error: "Questions JSON must be an array.",
        };
      }
      return { ok: true, questions: parsed };
    } catch {
      return { ok: false, status: 400, error: "Questions JSON is invalid." };
    }
  }
  return {
    ok: true,
    questions: splitList(rawQuestions).map((label) => ({
      type: "text",
      label,
      required: false,
    })),
  };
}

/** Loads role menus, ticket categories/panels/tickets, and permit nodes for the features page. */
export async function loadFeaturesPageData(guildId: string) {
  const prisma = getPrisma();

  const [groups, categories, panels, tickets, nodes] = await Promise.all([
    prisma.roleMenuGroup.findMany({
      where: { guildId },
      orderBy: { name: "asc" },
      include: { options: { orderBy: { position: "asc" } } },
    }),
    prisma.ticketCategory.findMany({
      where: { guildId },
      orderBy: { position: "asc" },
    }),
    prisma.ticketPanel.findMany({
      where: { guildId },
      orderBy: { createdAt: "desc" },
    }),
    prisma.ticket.findMany({
      where: { guildId },
      orderBy: { lastActivityAt: "desc" },
      take: 50,
      include: { category: { select: { name: true } } },
    }),
    fetchPermitNodes(guildId),
  ]);

  return {
    nodes,
    menus: groups.map((group) => ({
      ...group,
      createdAt: group.createdAt.toISOString(),
      updatedAt: group.updatedAt.toISOString(),
    })),
    categories: categories.map((category) => ({
      ...category,
      createdAt: category.createdAt.toISOString(),
      updatedAt: category.updatedAt.toISOString(),
    })),
    panels: panels.map((panel) => ({
      ...panel,
      createdAt: panel.createdAt.toISOString(),
      updatedAt: panel.updatedAt.toISOString(),
    })),
    tickets: tickets.map((ticket) => ({
      id: ticket.id,
      channelId: ticket.channelId,
      userId: ticket.userId,
      status: ticket.status,
      priority: ticket.priority,
      subject: ticket.subject,
      categoryName: ticket.category?.name ?? null,
      claimedBy: ticket.claimedBy,
      lastActivityAt: ticket.lastActivityAt.toISOString(),
      createdAt: ticket.createdAt.toISOString(),
    })),
  };
}

export async function saveRoleMenu(
  guildId: string,
  userId: string,
  input: z.infer<typeof RoleMenuGroupSchema>,
): Promise<DomainResult> {
  const existing = input.id
    ? await getPrisma().roleMenuGroup.findFirst({
        where: { id: input.id, guildId },
      })
    : null;
  if (input.id && !existing) {
    return { ok: false, status: 404, error: "Role menu not found." };
  }

  const payload = {
    name: input.name,
    description: input.description || null,
    mode: input.mode,
    requireOne: input.requireOne,
    autoToggle: input.autoToggle,
    maxSelections: input.maxSelections,
    tempDurationSeconds: input.tempDurationSeconds,
  };

  try {
    if (existing) {
      await getPrisma().roleMenuGroup.update({
        where: { id: existing.id },
        data: payload,
      });
    } else {
      await ensureGuild(guildId);
      await getPrisma().roleMenuGroup.create({
        data: { ...payload, guildId },
      });
    }
  } catch (error) {
    if (isPrismaCode(error, "P2002")) {
      return {
        ok: false,
        status: 409,
        error: "A role menu with that name already exists.",
      };
    }
    logger.error("[dashboard] role menu save failed", error);
    return { ok: false, status: 500, error: "Could not save the role menu." };
  }

  await recordAudit({
    guildId,
    userId,
    action: existing
      ? "dashboard.feature.role_menu.update"
      : "dashboard.feature.role_menu.create",
    targetId: input.name,
    targetType: "role_menu",
  });
  await invalidateGuildConfig(guildId);
  return {
    ok: true,
    success: existing ? "Role menu updated." : "Role menu created.",
  };
}

export async function deleteRoleMenu(
  guildId: string,
  userId: string,
  id: string,
): Promise<DomainResult> {
  const removed = await getPrisma().roleMenuGroup.deleteMany({
    where: { id, guildId },
  });
  if (removed.count === 0) {
    return { ok: false, status: 404, error: "Role menu not found." };
  }
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.feature.role_menu.delete",
    targetId: id,
    targetType: "role_menu",
  });
  await invalidateGuildConfig(guildId);
  return { ok: true, success: "Role menu deleted." };
}

export async function addRoleMenuOption(
  guildId: string,
  userId: string,
  input: z.infer<typeof RoleMenuOptionSchema>,
): Promise<DomainResult> {
  const group = await getPrisma().roleMenuGroup.findFirst({
    where: { id: input.groupId, guildId },
  });
  if (!group) return { ok: false, status: 404, error: "Role menu not found." };

  const targets = await verifyGuildTargets(guildId, { roles: [input.roleId] });
  if (!targets.ok) {
    return { ok: false, status: targets.status, error: targets.message };
  }

  try {
    await getPrisma().roleMenuOption.create({
      data: {
        groupId: group.id,
        roleId: input.roleId,
        label: input.label,
        emoji: input.emoji || null,
        description: input.description || null,
        position: input.position,
      },
    });
  } catch (error) {
    if (isPrismaCode(error, "P2002")) {
      return {
        ok: false,
        status: 409,
        error: "That role is already an option in this menu.",
      };
    }
    logger.error("[dashboard] role menu option failed", error);
    return {
      ok: false,
      status: 500,
      error: "Could not add the role menu option.",
    };
  }

  await recordAudit({
    guildId,
    userId,
    action: "dashboard.feature.role_menu.option_add",
    targetId: input.roleId,
    targetType: "role_menu_option",
    changes: { menu: group.name },
  });
  await invalidateGuildConfig(guildId);
  return { ok: true, success: "Role menu option added." };
}

export async function deleteRoleMenuOption(
  guildId: string,
  userId: string,
  optionId: string,
): Promise<DomainResult> {
  const option = await getPrisma().roleMenuOption.findFirst({
    where: { id: optionId, group: { guildId } },
  });
  if (!option) {
    return { ok: false, status: 404, error: "Role menu option not found." };
  }

  await getPrisma().roleMenuOption.delete({ where: { id: option.id } });
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.feature.role_menu.option_delete",
    targetId: option.id,
    targetType: "role_menu_option",
  });
  await invalidateGuildConfig(guildId);
  return { ok: true, success: "Role menu option removed." };
}

export async function saveTicketCategory(
  guildId: string,
  userId: string,
  input: z.infer<typeof TicketCategorySchema>,
): Promise<DomainResult> {
  const targets = await verifyGuildTargets(guildId, {
    roles: [
      ...input.staffRoleIds,
      ...input.pingRoleIds,
      ...input.requiredRoleIds,
    ],
  });
  if (!targets.ok) {
    return { ok: false, status: targets.status, error: targets.message };
  }

  const existing = input.id
    ? await getPrisma().ticketCategory.findFirst({
        where: { id: input.id, guildId },
      })
    : null;
  if (input.id && !existing) {
    return { ok: false, status: 404, error: "Ticket category not found." };
  }

  const payload = {
    name: input.name,
    emoji: input.emoji || null,
    description: input.description || null,
    staffRoleIds: input.staffRoleIds,
    pingRoleIds: input.pingRoleIds,
    requiredRoleIds: input.requiredRoleIds,
    questions: input.questions as Prisma.InputJsonValue,
    namingTemplate: input.namingTemplate,
    defaultPriority: input.defaultPriority,
    openingMessage: input.openingMessage || null,
    cooldownSeconds: input.cooldownSeconds,
    memberLimit: input.memberLimit,
    totalLimit: input.totalLimit,
    claimingEnabled: input.claimingEnabled,
    feedbackEnabled: input.feedbackEnabled,
    position: input.position,
    enabled: input.enabled,
  };

  try {
    if (existing) {
      await getPrisma().ticketCategory.update({
        where: { id: existing.id },
        data: payload,
      });
    } else {
      await ensureGuild(guildId);
      await getPrisma().ticketCategory.create({
        data: { ...payload, guildId },
      });
    }
  } catch (error) {
    if (isPrismaCode(error, "P2002")) {
      return {
        ok: false,
        status: 409,
        error: "A ticket category with that name already exists.",
      };
    }
    logger.error("[dashboard] ticket category save failed", error);
    return {
      ok: false,
      status: 500,
      error: "Could not save the ticket category.",
    };
  }

  await recordAudit({
    guildId,
    userId,
    action: existing
      ? "dashboard.feature.ticket_category.update"
      : "dashboard.feature.ticket_category.create",
    targetId: input.name,
    targetType: "ticket_category",
  });
  await invalidateGuildConfig(guildId);
  return {
    ok: true,
    success: existing ? "Ticket category updated." : "Ticket category created.",
  };
}

export async function deleteTicketCategory(
  guildId: string,
  userId: string,
  id: string,
): Promise<DomainResult> {
  const removed = await getPrisma().ticketCategory.deleteMany({
    where: { id, guildId },
  });
  if (removed.count === 0) {
    return { ok: false, status: 404, error: "Ticket category not found." };
  }
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.feature.ticket_category.delete",
    targetId: id,
    targetType: "ticket_category",
  });
  await invalidateGuildConfig(guildId);
  return { ok: true, success: "Ticket category deleted." };
}

export async function createTicketPanel(
  guildId: string,
  userId: string,
  input: z.infer<typeof TicketPanelSchema>,
): Promise<DomainResult> {
  const targets = await verifyGuildTargets(guildId, {
    channels: [input.channelId],
  });
  if (!targets.ok) {
    return { ok: false, status: targets.status, error: targets.message };
  }

  if (input.categoryIds.length > 0) {
    const valid = await getPrisma().ticketCategory.count({
      where: { guildId, id: { in: input.categoryIds } },
    });
    if (valid !== input.categoryIds.length) {
      return {
        ok: false,
        status: 400,
        error: "One or more categories are invalid.",
      };
    }
  }

  let panel: { id: string };
  try {
    await ensureGuild(guildId);
    panel = await getPrisma().ticketPanel.create({
      data: {
        guildId,
        channelId: input.channelId,
        title: input.title,
        description: input.description || null,
        categoryIds: input.categoryIds,
      },
      select: { id: true },
    });
  } catch (error) {
    logger.error("[dashboard] ticket panel save failed", error);
    return {
      ok: false,
      status: 500,
      error: "Could not create the ticket panel.",
    };
  }
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.feature.ticket_panel.create",
    targetId: panel.id,
    targetType: "ticket_panel",
  });
  await invalidateGuildConfig(guildId);
  return { ok: true, success: "Ticket panel record created." };
}

export async function deleteTicketPanel(
  guildId: string,
  userId: string,
  id: string,
): Promise<DomainResult> {
  const removed = await getPrisma().ticketPanel.deleteMany({
    where: { id, guildId },
  });
  if (removed.count === 0) {
    return { ok: false, status: 404, error: "Ticket panel not found." };
  }
  await recordAudit({
    guildId,
    userId,
    action: "dashboard.feature.ticket_panel.delete",
    targetId: id,
    targetType: "ticket_panel",
  });
  await invalidateGuildConfig(guildId);
  return { ok: true, success: "Ticket panel deleted." };
}
