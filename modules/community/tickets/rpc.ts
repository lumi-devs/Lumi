import type {
  ModuleRpcContext,
  ModuleRpcRoute,
  ModuleServices,
} from "@lumi/module-kit";
import { roleIdsFrom } from "@lumi/permits";
import {
  authorizeDashboardActor,
  type DashboardActor,
  isSnowflakeId,
} from "../../shared/dashboard-auth.js";
import { type TicketAccess, ticketAccess } from "./access.js";
import { getTicketsConfig, type TicketsConfig } from "./config.js";
import { claimingEnabledFor } from "./policy.js";
import {
  findTicketById,
  invalidateTicketChannelCache,
  listCategories,
  type TicketRecord,
} from "./repository.js";
import { ensureTicketSla, type SlaRecord, slaKey } from "./sla.js";
import { closeTicket, resolveThread } from "./ticket-service.js";
import { isPriority } from "./validation.js";

const PathPrefix = "/api/v1/guilds/:guildId";
const QuestionLimit = 5;
const QuestionLabelLimit = 45;

interface Body {
  readonly [key: string]: unknown;
}

function isRecord(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed.length <= max ? trimmed : undefined;
}

function idList(value: unknown, max: number): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  const ids = value.filter((entry): entry is string => isSnowflakeId(entry));
  return ids.length === value.length && ids.length <= max ? ids : undefined;
}

function boundedInt(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max
    ? parsed
    : undefined;
}

function booleanValue(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function iso(timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString();
}

function questionsValue(value: unknown): unknown[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > QuestionLimit) return undefined;
  for (const question of value) {
    if (!isRecord(question)) return undefined;
    const label = text(question.label, QuestionLabelLimit);
    if (!label) return undefined;
    if (question.type !== "text" && question.type !== "menu") return undefined;
  }
  return value;
}

async function readBody(ctx: ModuleRpcContext): Promise<Body | null> {
  try {
    const body = await ctx.readJsonBody();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

async function authorize(
  ctx: ModuleRpcContext,
  services: ModuleServices,
  body: Body | null,
) {
  if (!body) {
    ctx.finish(400, { error: "invalid_body" });
    return null;
  }
  const result = await authorizeDashboardActor(
    services,
    ctx.params.guildId ?? "",
    body.actorId,
  );
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return null;
  }
  return { body, actor: result.actor };
}

async function authorizeBody(
  ctx: ModuleRpcContext,
  services: ModuleServices,
) {
  return authorize(ctx, services, await readBody(ctx));
}

async function authorizeQuery(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<DashboardActor | null> {
  const result = await authorizeDashboardActor(
    services,
    ctx.params.guildId ?? "",
    ctx.url.searchParams.get("actorId"),
  );
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return null;
  }
  return result.actor;
}

/**
 * Loads the ticket named by the route and rejects tickets from another guild.
 */
async function loadTicket(
  ctx: ModuleRpcContext,
  services: ModuleServices,
  actor: DashboardActor,
): Promise<TicketRecord | null> {
  const ticket = await findTicketById(services, ctx.params.ticketId ?? "");
  if (!ticket || ticket.guildId !== actor.guild.id) {
    ctx.finish(404, { error: "ticket_not_found" });
    return null;
  }
  return ticket;
}

/**
 * Resolves the actor's ticket staff access for one ticket. Bot owners bypass
 * the permit chain; everyone else needs `tickets.admin`, `tickets.manage`, or a
 * staff role of the guild or the ticket's category.
 */
async function staffAccess(
  ctx: ModuleRpcContext,
  services: ModuleServices,
  actor: DashboardActor,
  ticket: TicketRecord,
): Promise<{ config: TicketsConfig; access: TicketAccess } | null> {
  const guildId = actor.guild.id;
  const config = await getTicketsConfig(services, guildId);
  const access: TicketAccess = actor.privileged
    ? { isStaff: true, isAdmin: true }
    : await ticketAccess(
        services,
        {
          guildId,
          guildOwnerId: actor.guild.ownerId,
          userId: actor.userId,
          roleIds: roleIdsFrom(actor.member, guildId),
          channelId: ticket.channelId,
          memberPermissions: actor.member.permissions,
        },
        config,
        ticket.category?.staffRoleIds ?? [],
      );
  if (!access.isStaff) {
    ctx.finish(403, { error: "forbidden" });
    return null;
  }
  return { config, access };
}

async function handleCreateCategory(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorize(ctx, services, await readBody(ctx));
  if (!input) return;
  const { body, actor } = input;

  const name = text(body.name, 64);
  const emoji = optionalText(body.emoji, 32);
  const description = optionalText(body.description, 500);
  const staffRoleIds = idList(body.staffRoleIds, 50);
  const pingRoleIds = idList(body.pingRoleIds, 50);
  const requiredRoleIds = idList(body.requiredRoleIds, 50);
  const questions = questionsValue(body.questions);
  const namingTemplate = text(body.namingTemplate, 100);
  const priority = body.defaultPriority;
  const openingMessage = optionalText(body.openingMessage, 2000);
  const cooldownSeconds = boundedInt(body.cooldownSeconds ?? 0, 0, 86_400);
  const memberLimit = boundedInt(body.memberLimit ?? 0, 0, 25);
  const totalLimit = boundedInt(body.totalLimit ?? 0, 0, 500);
  const position = boundedInt(body.position ?? 0, 0, 10_000);
  const claimingEnabled = booleanValue(body.claimingEnabled);
  const feedbackEnabled = booleanValue(body.feedbackEnabled);
  const enabled = booleanValue(body.enabled);

  if (
    !name ||
    emoji === undefined ||
    description === undefined ||
    !staffRoleIds ||
    !pingRoleIds ||
    !requiredRoleIds ||
    !questions ||
    !namingTemplate ||
    typeof priority !== "string" ||
    !isPriority(priority) ||
    openingMessage === undefined ||
    cooldownSeconds === undefined ||
    memberLimit === undefined ||
    totalLimit === undefined ||
    position === undefined ||
    claimingEnabled === undefined ||
    feedbackEnabled === undefined ||
    enabled === undefined
  ) {
    ctx.finish(400, { error: "invalid_body" });
    return;
  }

  const category = await services.db.tickets.createCategory({
    guildId: actor.guild.id,
    name,
    emoji,
    description,
    staffRoleIds,
    pingRoleIds,
    requiredRoleIds,
    questions,
    namingTemplate,
    defaultPriority: priority,
    openingMessage,
    cooldownSeconds,
    memberLimit,
    totalLimit,
    claimingEnabled,
    feedbackEnabled,
    position,
    enabled,
  });
  ctx.finish(200, { category: { id: category.id, name: category.name } });
}

async function handleUpdateCategory(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorize(ctx, services, await readBody(ctx));
  if (!input) return;
  const { body, actor } = input;

  const categoryId = ctx.params.categoryId ?? "";
  const matches = await listCategories(services, actor.guild.id, { ids: [categoryId] });
  if (matches.length === 0) {
    ctx.finish(404, { error: "category_not_found" });
    return;
  }

  const update: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = text(body.name, 64);
    if (!name) {
      ctx.finish(400, { error: "invalid_name" });
      return;
    }
    update.name = name;
  }
  if (body.emoji !== undefined) {
    const emoji = optionalText(body.emoji, 32);
    if (emoji === undefined) {
      ctx.finish(400, { error: "invalid_body" });
      return;
    }
    update.emoji = emoji;
  }
  if (body.description !== undefined) {
    const description = optionalText(body.description, 500);
    if (description === undefined) {
      ctx.finish(400, { error: "invalid_body" });
      return;
    }
    update.description = description;
  }
  for (const key of ["staffRoleIds", "pingRoleIds", "requiredRoleIds"] as const) {
    if (body[key] !== undefined) {
      const ids = idList(body[key], 50);
      if (!ids) {
        ctx.finish(400, { error: "invalid_body" });
        return;
      }
      update[key] = ids;
    }
  }
  if (body.questions !== undefined) {
    const questions = questionsValue(body.questions);
    if (!questions) {
      ctx.finish(400, { error: "invalid_questions" });
      return;
    }
    update.questions = questions;
  }
  if (body.namingTemplate !== undefined) {
    const template = text(body.namingTemplate, 100);
    if (!template) {
      ctx.finish(400, { error: "invalid_body" });
      return;
    }
    update.namingTemplate = template;
  }
  if (body.defaultPriority !== undefined) {
    if (
      typeof body.defaultPriority !== "string" ||
      !isPriority(body.defaultPriority)
    ) {
      ctx.finish(400, { error: "invalid_priority" });
      return;
    }
    update.defaultPriority = body.defaultPriority;
  }
  if (body.openingMessage !== undefined) {
    const message = optionalText(body.openingMessage, 2000);
    if (message === undefined) {
      ctx.finish(400, { error: "invalid_body" });
      return;
    }
    update.openingMessage = message;
  }
  for (const [key, min, max] of [
    ["cooldownSeconds", 0, 86_400],
    ["memberLimit", 0, 25],
    ["totalLimit", 0, 500],
    ["position", 0, 10_000],
  ] as const) {
    if (body[key] !== undefined) {
      const value = boundedInt(body[key], min, max);
      if (value === undefined) {
        ctx.finish(400, { error: "invalid_body" });
        return;
      }
      update[key] = value;
    }
  }
  for (const key of ["claimingEnabled", "feedbackEnabled", "enabled"] as const) {
    if (body[key] !== undefined) {
      const value = booleanValue(body[key]);
      if (value === undefined) {
        ctx.finish(400, { error: "invalid_body" });
        return;
      }
      update[key] = value;
    }
  }

  await services.db.tickets.updateCategory(categoryId, update);
  ctx.finish(200, { category: { id: categoryId } });
}

async function handleDeleteCategory(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorize(ctx, services, await readBody(ctx));
  if (!input) return;
  const { actor } = input;

  const categoryId = ctx.params.categoryId ?? "";
  const matches = await listCategories(services, actor.guild.id, {
    ids: [categoryId],
  });
  if (matches.length === 0) {
    ctx.finish(404, { error: "category_not_found" });
    return;
  }
  await services.db.tickets.deleteCategory(categoryId);
  ctx.finish(200, { ok: true });
}

async function handleCreatePanel(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorize(ctx, services, await readBody(ctx));
  if (!input) return;
  const { body, actor } = input;

  const channelId = body.channelId;
  const title = text(body.title, 100);
  const description = optionalText(body.description, 1000);
  const categoryIds = idList(body.categoryIds ?? [], 50);
  if (
    !isSnowflakeId(channelId) ||
    !title ||
    description === undefined ||
    !categoryIds
  ) {
    ctx.finish(400, { error: "invalid_body" });
    return;
  }
  if (categoryIds.length > 0) {
    const valid = await listCategories(services, actor.guild.id, {
      ids: categoryIds,
    });
    if (valid.length !== categoryIds.length) {
      ctx.finish(400, { error: "unknown_category" });
      return;
    }
  }

  const panel = await services.db.tickets.createPanel({
    guildId: actor.guild.id,
    channelId,
    title,
    description,
    categoryIds,
  });
  ctx.finish(200, { panel: { id: panel.id } });
}

async function handleDeletePanel(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorize(ctx, services, await readBody(ctx));
  if (!input) return;
  const { actor } = input;

  const panelId = ctx.params.panelId ?? "";
  const panel = await services.db.tickets.findPanel(panelId);
  if (!panel || panel.guildId !== actor.guild.id) {
    ctx.finish(404, { error: "panel_not_found" });
    return;
  }
  await services.db.tickets.deletePanel(panelId);
  ctx.finish(200, { ok: true });
}

async function handleCloseTicket(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorizeBody(ctx, services);
  if (!input) return;
  const { body, actor } = input;

  const ticket = await loadTicket(ctx, services, actor);
  if (!ticket) return;
  if (!(await staffAccess(ctx, services, actor, ticket))) return;
  if (ticket.status !== "open") {
    ctx.finish(409, { error: "ticket_already_closed" });
    return;
  }
  const reason =
    typeof body.reason === "string" ? body.reason.trim().slice(0, 400) : null;
  const result = await closeTicket(
    services,
    actor.guild,
    ticket,
    actor.userId,
    reason,
  );
  ctx.finish(200, {
    closed: result.closed,
    channelId: result.ticket.channelId,
  });
}

async function handleReopenTicket(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorizeBody(ctx, services);
  if (!input) return;
  const { actor } = input;

  const ticket = await loadTicket(ctx, services, actor);
  if (!ticket) return;
  const staff = await staffAccess(ctx, services, actor, ticket);
  if (!staff) return;
  if (ticket.status !== "closed") {
    ctx.finish(409, { error: "ticket_not_closed" });
    return;
  }

  const now = new Date();
  const reopened: TicketRecord = {
    ...ticket,
    status: "open",
    closedBy: null,
    closedAt: null,
    closeReason: null,
    lastActivityAt: now,
  };
  await services.db.tickets.updateTicket(ticket.id, {
    status: "open",
    closedBy: null,
    closedAt: null,
    closeReason: null,
    lastActivityAt: now,
  });
  await invalidateTicketChannelCache(services, ticket.channelId);
  await ensureTicketSla(services, reopened, staff.config, {
    startedAt: now,
    resetNotifications: true,
  }).catch(() => null);

  const thread = await resolveThread(services, actor.guild, ticket.channelId);
  if (thread) {
    await thread.setLocked(false).catch(() => undefined);
    await thread
      .setArchived(false, "Reopened from the dashboard")
      .catch(() => undefined);
  }

  ctx.finish(200, { ticket: { id: ticket.id, status: "open" } });
}

async function handleClaimTicket(
  ctx: ModuleRpcContext,
  services: ModuleServices,
  unclaim: boolean,
): Promise<void> {
  const input = await authorizeBody(ctx, services);
  if (!input) return;
  const { actor } = input;

  const ticket = await loadTicket(ctx, services, actor);
  if (!ticket) return;
  const staff = await staffAccess(ctx, services, actor, ticket);
  if (!staff) return;
  if (ticket.status !== "open") {
    ctx.finish(409, { error: "ticket_closed" });
    return;
  }

  if (unclaim) {
    if (!ticket.claimedBy) {
      ctx.finish(409, { error: "ticket_not_claimed" });
      return;
    }
    const released =
      ticket.claimedBy === actor.userId || staff.access.isAdmin
        ? await services.db.tickets.releaseTicketIfClaimed(ticket.id)
        : await services.db.tickets.releaseTicketIfClaimedBy(
            ticket.id,
            actor.userId,
          );
    if (released.count === 0) {
      ctx.finish(409, { error: "claim_changed" });
      return;
    }
  } else {
    if (!claimingEnabledFor(ticket.category)) {
      ctx.finish(400, { error: "claiming_disabled" });
      return;
    }
    if (ticket.claimedBy === actor.userId) {
      ctx.finish(200, { claimedBy: actor.userId });
      return;
    }
    if (ticket.claimedBy && !staff.access.isAdmin) {
      ctx.finish(409, { error: "already_claimed" });
      return;
    }
    const claimed = await services.db.tickets.claimTicketAsAdmin(
      ticket.id,
      actor.userId,
      new Date(),
    );
    if (claimed.count === 0) {
      ctx.finish(409, { error: "already_claimed" });
      return;
    }
  }

  await invalidateTicketChannelCache(services, ticket.channelId);
  ctx.finish(200, { claimedBy: unclaim ? null : actor.userId });
}

/**
 * Assigns the ticket to another member (or releases it). Only ticket admins may
 * assign to a member without ticket staff access; staff may assign to staff.
 */
async function handleAssignTicket(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorizeBody(ctx, services);
  if (!input) return;
  const { body, actor } = input;

  const ticket = await loadTicket(ctx, services, actor);
  if (!ticket) return;
  const staff = await staffAccess(ctx, services, actor, ticket);
  if (!staff) return;
  if (ticket.status !== "open") {
    ctx.finish(409, { error: "ticket_closed" });
    return;
  }

  const assigneeId = body.userId;
  if (assigneeId === null) {
    const released = await services.db.tickets.releaseTicketIfClaimed(
      ticket.id,
    );
    if (released.count === 0) {
      ctx.finish(409, { error: "ticket_not_claimed" });
      return;
    }
    await invalidateTicketChannelCache(services, ticket.channelId);
    ctx.finish(200, { claimedBy: null });
    return;
  }
  if (!isSnowflakeId(assigneeId)) {
    ctx.finish(400, { error: "invalid_user" });
    return;
  }
  if (assigneeId === ticket.userId) {
    ctx.finish(400, { error: "invalid_user" });
    return;
  }

  const guildId = actor.guild.id;
  const assignee = await actor.guild.members
    .fetch(assigneeId)
    .catch(() => null);
  if (!assignee) {
    ctx.finish(404, { error: "member_not_found" });
    return;
  }
  if (assignee.user.bot) {
    ctx.finish(400, { error: "invalid_user" });
    return;
  }
  if (!staff.access.isAdmin) {
    const assigneeIsStaff = await ticketAccess(
      services,
      {
        guildId,
        guildOwnerId: actor.guild.ownerId,
        userId: assignee.id,
        roleIds: roleIdsFrom(assignee, guildId),
        channelId: ticket.channelId,
        memberPermissions: assignee.permissions,
      },
      staff.config,
      ticket.category?.staffRoleIds ?? [],
    );
    if (!assigneeIsStaff.isStaff) {
      ctx.finish(403, { error: "assignee_not_staff" });
      return;
    }
  }

  const claimed = await services.db.tickets.claimTicketAsAdmin(
    ticket.id,
    assignee.id,
    new Date(),
  );
  if (claimed.count === 0) {
    ctx.finish(409, { error: "assign_failed" });
    return;
  }

  await invalidateTicketChannelCache(services, ticket.channelId);
  const thread = await resolveThread(services, actor.guild, ticket.channelId);
  if (thread) {
    await thread.members.add(assignee.id).catch(() => undefined);
  }

  ctx.finish(200, { claimedBy: assignee.id });
}

async function handleTicketSla(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeQuery(ctx, services);
  if (!actor) return;

  const ticket = await loadTicket(ctx, services, actor);
  if (!ticket) return;
  const staff = await staffAccess(ctx, services, actor, ticket);
  if (!staff) return;

  const record = await services.data
    .guild(actor.guild.id)
    .get<SlaRecord>(slaKey(ticket.id));
  ctx.finish(200, {
    enabled: staff.config.slaEnabled,
    record: record
      ? {
          priority: record.priority,
          startedAt: iso(record.startedAt),
          firstResponseDueAt: iso(record.firstResponseDueAt),
          resolutionDueAt: iso(record.resolutionDueAt),
          firstResponseBreachedAt: iso(record.firstResponseBreachedAt),
          resolutionBreachedAt: iso(record.resolutionBreachedAt),
          firstResponseNotified: record.firstResponseNotified,
          resolutionNotified: record.resolutionNotified,
        }
      : null,
  });
}

export const ticketRpcRoutes: readonly ModuleRpcRoute[] = [
  {
    path: `${PathPrefix}/ticket-categories`,
    method: "POST",
    handler: handleCreateCategory,
  },
  {
    path: `${PathPrefix}/ticket-categories/:categoryId`,
    method: "PATCH",
    handler: handleUpdateCategory,
  },
  {
    path: `${PathPrefix}/ticket-categories/:categoryId`,
    method: "DELETE",
    handler: handleDeleteCategory,
  },
  {
    path: `${PathPrefix}/ticket-panels`,
    method: "POST",
    handler: handleCreatePanel,
  },
  {
    path: `${PathPrefix}/ticket-panels/:panelId`,
    method: "DELETE",
    handler: handleDeletePanel,
  },
  {
    path: `${PathPrefix}/tickets/:ticketId/close`,
    method: "POST",
    handler: handleCloseTicket,
  },
  {
    path: `${PathPrefix}/tickets/:ticketId/reopen`,
    method: "POST",
    handler: handleReopenTicket,
  },
  {
    path: `${PathPrefix}/tickets/:ticketId/claim`,
    method: "POST",
    handler: (ctx, services) => handleClaimTicket(ctx, services, false),
  },
  {
    path: `${PathPrefix}/tickets/:ticketId/claim`,
    method: "DELETE",
    handler: (ctx, services) => handleClaimTicket(ctx, services, true),
  },
  {
    path: `${PathPrefix}/tickets/:ticketId/assign`,
    method: "POST",
    handler: handleAssignTicket,
  },
  {
    path: `${PathPrefix}/tickets/:ticketId/sla`,
    method: "GET",
    handler: handleTicketSla,
  },
];
