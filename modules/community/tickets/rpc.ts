import type { ModuleRpcContext, ModuleServices } from "@lumi/module-kit";
import { authorizeDashboardActor, isSnowflakeId } from "../../shared/dashboard-auth.js";
import { claimingEnabledFor } from "./policy.js";
import {
  findTicketById,
  invalidateTicketChannelCache,
  listCategories,
} from "./repository.js";
import { closeTicket } from "./ticket-service.js";

const PathPrefix = "/api/v1/guilds/:guildId";
const QuestionLimit = 5;
const QuestionLabelLimit = 45;
const Priorities = new Set(["low", "normal", "high", "urgent"]);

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
    !Priorities.has(priority) ||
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
      !Priorities.has(body.defaultPriority)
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
  const input = await authorize(ctx, services, await readBody(ctx));
  if (!input) return;
  const { body, actor } = input;

  const ticketId = ctx.params.ticketId ?? "";
  const ticket = await findTicketById(services, ticketId);
  if (!ticket || ticket.guildId !== actor.guild.id) {
    ctx.finish(404, { error: "ticket_not_found" });
    return;
  }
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

async function handleClaimTicket(
  ctx: ModuleRpcContext,
  services: ModuleServices,
  unclaim: boolean,
): Promise<void> {
  const input = await authorize(ctx, services, await readBody(ctx));
  if (!input) return;
  const { actor } = input;

  const ticketId = ctx.params.ticketId ?? "";
  const ticket = await findTicketById(services, ticketId);
  if (!ticket || ticket.guildId !== actor.guild.id) {
    ctx.finish(404, { error: "ticket_not_found" });
    return;
  }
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
      ticket.claimedBy === actor.userId
        ? await services.db.tickets.releaseTicketIfClaimedBy(
            ticket.id,
            actor.userId,
          )
        : await services.db.tickets.releaseTicketIfClaimed(ticket.id);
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

export function registerTicketRoutes(services: ModuleServices): Array<() => void> {
  const register = services.rpc?.registerRoute.bind(services.rpc);
  if (!register) return [];
  return [
    register({
      path: `${PathPrefix}/ticket-categories`,
      method: "POST",
      handler: handleCreateCategory,
    }),
    register({
      path: `${PathPrefix}/ticket-categories/:categoryId`,
      method: "PATCH",
      handler: handleUpdateCategory,
    }),
    register({
      path: `${PathPrefix}/ticket-categories/:categoryId`,
      method: "DELETE",
      handler: handleDeleteCategory,
    }),
    register({
      path: `${PathPrefix}/ticket-panels`,
      method: "POST",
      handler: handleCreatePanel,
    }),
    register({
      path: `${PathPrefix}/ticket-panels/:panelId`,
      method: "DELETE",
      handler: handleDeletePanel,
    }),
    register({
      path: `${PathPrefix}/tickets/:ticketId/close`,
      method: "POST",
      handler: handleCloseTicket,
    }),
    register({
      path: `${PathPrefix}/tickets/:ticketId/claim`,
      method: "POST",
      handler: (ctx, svc) => handleClaimTicket(ctx, svc, false),
    }),
    register({
      path: `${PathPrefix}/tickets/:ticketId/claim`,
      method: "DELETE",
      handler: (ctx, svc) => handleClaimTicket(ctx, svc, true),
    }),
  ];
}
