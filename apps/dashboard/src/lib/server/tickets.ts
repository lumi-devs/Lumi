import type { Prisma } from "@prisma/client";
import { recordAudit } from "./audit.js";
import { getPrisma } from "./prisma.js";
import {
  assignTicketViaRpc,
  claimTicketViaRpc,
  closeTicketViaRpc,
  fetchMemberDisplayName,
  fetchTicketSla,
  reopenTicketViaRpc,
  type TicketSlaRecord,
} from "./rpc.js";
import { type DomainResult, IdSchema, z } from "./validation.js";

const TicketListPageSize = 25;
const TicketMessageLimit = 25;
const TicketNoteLimit = 10;

const CategoryIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "Expected a ticket category id.");

const TicketPriorities = ["low", "normal", "high", "urgent"] as const;

export interface TicketFilters {
  status: "open" | "closed" | "all";
  categoryId: string | null;
  priority: string | null;
  unassigned: boolean;
  page: number;
}

/** Reads and bounds the list filters from the page query string. */
export function parseTicketFilters(url: URL): TicketFilters {
  const params = url.searchParams;
  const status = params.get("status");
  const categoryId = params.get("category") ?? "";
  const priority = params.get("priority");
  const page = Number.parseInt(params.get("page") ?? "1", 10);

  return {
    status:
      status === "closed" || status === "all" || status === "open"
        ? status
        : "open",
    categoryId: CategoryIdSchema.safeParse(categoryId).success
      ? categoryId
      : null,
    priority: (TicketPriorities as readonly string[]).includes(priority ?? "")
      ? priority
      : null,
    unassigned: params.get("unassigned") === "1",
    page: Number.isInteger(page) && page >= 1 ? Math.min(page, 100) : 1,
  };
}

/** Builds the query string for one filtered list page. */
export function ticketListHref(filters: TicketFilters, page: number): string {
  const params = new URLSearchParams();
  if (filters.status !== "open") params.set("status", filters.status);
  if (filters.categoryId) params.set("category", filters.categoryId);
  if (filters.priority) params.set("priority", filters.priority);
  if (filters.unassigned) params.set("unassigned", "1");
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query.length > 0 ? `?${query}` : "?";
}

function ticketWhere(
  guildId: string,
  filters: TicketFilters,
): Prisma.TicketWhereInput {  return {
    guildId,
    ...(filters.status === "all" ? {} : { status: filters.status }),
    ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
    ...(filters.priority ? { priority: filters.priority } : {}),
    ...(filters.unassigned ? { claimedBy: null } : {}),
  };
}

export interface TicketListItem {
  id: string;
  channelId: string;
  userId: string;
  status: string;
  priority: string;
  subject: string | null;
  categoryName: string | null;
  claimedBy: string | null;
  lastActivityAt: string;
  createdAt: string;
  closedAt: string | null;
}

export interface TicketListData {
  tickets: TicketListItem[];
  total: number;
  page: number;
  totalPages: number;
  categories: Array<{ id: string; name: string }>;
}

/** One bounded page of tickets for the guild, filtered as requested. */
export async function loadTicketList(
  guildId: string,
  filters: TicketFilters,
): Promise<TicketListData> {
  const prisma = getPrisma();
  const where = ticketWhere(guildId, filters);
  const [total, rows, categories] = await Promise.all([
    prisma.ticket.count({ where }),
    prisma.ticket.findMany({
      where,
      orderBy: [{ lastActivityAt: "desc" }],
      skip: (filters.page - 1) * TicketListPageSize,
      take: TicketListPageSize,
      include: { category: { select: { name: true } } },
    }),
    prisma.ticketCategory.findMany({
      where: { guildId },
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: { id: true, name: true },
    }),
  ]);

  return {
    tickets: rows.map((ticket) => ({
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
      closedAt: ticket.closedAt?.toISOString() ?? null,
    })),
    total,
    page: filters.page,
    totalPages: Math.max(1, Math.ceil(total / TicketListPageSize)),
    categories,
  };
}

const EntityMap: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&#x27;": "'",
};

/**
 * Archived ticket text is stored HTML-escaped by the bot. Decoding it here lets
 * the template render it as plain text, where Svelte escapes it again.
 */
function decodeArchivedText(value: string): string {
  return value.replace(
    /&(?:amp|lt|gt|quot|#39|apos|#x27);/g,
    (entity) => EntityMap[entity] ?? entity,
  );
}

export interface TicketDetailMessage {
  id: string;
  authorId: string;
  authorName: string;
  content: string;
  attachmentCount: number;
  createdAt: string;
}

export interface TicketDetailData {
  id: string;
  channelId: string;
  userId: string;
  openerName: string | null;
  status: string;
  priority: string;
  subject: string | null;
  categoryId: string | null;
  categoryName: string | null;
  claimedBy: string | null;
  assigneeName: string | null;
  claimedAt: string | null;
  firstResponseAt: string | null;
  closedBy: string | null;
  closedByName: string | null;
  closedAt: string | null;
  closeReason: string | null;
  transcriptUrl: string | null;
  feedback: number | null;
  feedbackComment: string | null;
  lastActivityAt: string;
  createdAt: string;
  messages: TicketDetailMessage[];
  notes: Array<{
    id: string;
    authorId: string;
    content: string;
    createdAt: string;
  }>;
  sla: { enabled: boolean; record: TicketSlaRecord | null } | null;
  slaError: string | null;
}

function attachmentCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/**
 * Loads one ticket with bounded message and note pages. Guild scoping is part
 * of the query so a ticket id from another server returns `null`.
 */
export async function loadTicketDetail(
  guildId: string,
  actorId: string,
  ticketId: string,
): Promise<TicketDetailData | null> {
  const prisma = getPrisma();
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, guildId },
    include: { category: { select: { id: true, name: true } } },
  });
  if (!ticket) return null;

  const [messages, notes, sla] = await Promise.all([
    prisma.ticketMessage.findMany({
      where: { ticketId: ticket.id },
      orderBy: { createdAt: "desc" },
      take: TicketMessageLimit,
    }),
    prisma.ticketNote.findMany({
      where: { ticketId: ticket.id },
      orderBy: { createdAt: "desc" },
      take: TicketNoteLimit,
    }),
    fetchTicketSla(guildId, actorId, ticket.id).catch(() => null),
  ]);

  const names = new Map<string, string | null>();
  for (const userId of [ticket.userId, ticket.claimedBy, ticket.closedBy]) {
    if (!userId || names.has(userId)) continue;
    names.set(userId, await fetchMemberDisplayName(guildId, userId).catch(() => null));
  }

  return {
    id: ticket.id,
    channelId: ticket.channelId,
    userId: ticket.userId,
    openerName: names.get(ticket.userId) ?? null,
    status: ticket.status,
    priority: ticket.priority,
    subject: ticket.subject,
    categoryId: ticket.category?.id ?? null,
    categoryName: ticket.category?.name ?? null,
    claimedBy: ticket.claimedBy,
    assigneeName: ticket.claimedBy ? (names.get(ticket.claimedBy) ?? null) : null,
    claimedAt: ticket.claimedAt?.toISOString() ?? null,
    firstResponseAt: ticket.firstResponseAt?.toISOString() ?? null,
    closedBy: ticket.closedBy,
    closedByName: ticket.closedBy ? (names.get(ticket.closedBy) ?? null) : null,
    closedAt: ticket.closedAt?.toISOString() ?? null,
    closeReason: ticket.closeReason,
    transcriptUrl: ticket.transcriptUrl,
    feedback: ticket.feedback,
    feedbackComment: ticket.feedbackComment,
    lastActivityAt: ticket.lastActivityAt.toISOString(),
    createdAt: ticket.createdAt.toISOString(),
    messages: messages.reverse().map((message) => ({
      id: message.id,
      authorId: message.authorId,
      authorName: message.authorName,
      content: decodeArchivedText(message.content),
      attachmentCount: attachmentCount(message.attachments),
      createdAt: message.createdAt.toISOString(),
    })),
    notes: notes.reverse().map((note) => ({
      id: note.id,
      authorId: note.authorId,
      content: decodeArchivedText(note.content),
      createdAt: note.createdAt.toISOString(),
    })),
    sla: sla?.ok ? sla.data : null,
    slaError: sla && !sla.ok ? sla.error : null,
  };
}

const TicketErrorMessages: Record<string, string> = {
  ticket_not_found: "That ticket no longer exists in this server.",
  ticket_already_closed: "The ticket is already closed.",
  ticket_not_closed: "The ticket is already open.",
  ticket_closed: "Reopen the ticket before changing it.",
  ticket_not_claimed: "The ticket is not assigned.",
  already_claimed: "Another staff member already claimed this ticket.",
  claim_changed: "The assignment changed while you were looking at it. Retry.",
  claiming_disabled: "Claiming is disabled for this ticket's category.",
  assignee_not_staff: "Choose a member with a ticket staff role for this category.",
  invalid_user: "Choose a member of this server who did not open the ticket.",
  member_not_found: "That member is not in this server.",
  forbidden: "You need ticket staff access to do that.",
  invalid_body: "The form was incomplete. Reload the page and retry.",
  assign_failed: "The assignment could not be saved. Retry.",
  "not found":
    "The Tickets module is off in this server, so ticket actions are unavailable.",
};

function ticketFailure(error: string): DomainResult {
  if (error === "forbidden") {
    return {
      ok: false,
      status: 403,
      error:
        "You need a ticket staff role or the tickets.manage permit to do that.",
    };
  }
  return {
    ok: false,
    status: 400,
    error: TicketErrorMessages[error] ?? `The bot rejected it: ${error}`,
  };
}

export async function closeTicket(
  guildId: string,
  userId: string,
  ticketId: string,
  reason: string | null,
): Promise<DomainResult> {
  const result = await closeTicketViaRpc(guildId, userId, ticketId, reason);
  if (!result.ok) return ticketFailure(result.error);

  await recordAudit({
    guildId,
    userId,
    action: "dashboard.ticket.close",
    targetId: ticketId,
    targetType: "ticket",
    changes: { reason },
  });
  return {
    ok: true,
    success: result.data.closed
      ? "Ticket closed."
      : "Ticket was already closed.",
  };
}

export async function reopenTicket(
  guildId: string,
  userId: string,
  ticketId: string,
): Promise<DomainResult> {
  const result = await reopenTicketViaRpc(guildId, userId, ticketId);
  if (!result.ok) return ticketFailure(result.error);

  await recordAudit({
    guildId,
    userId,
    action: "dashboard.ticket.reopen",
    targetId: ticketId,
    targetType: "ticket",
  });
  return { ok: true, success: "Ticket reopened." };
}

export async function assignTicket(
  guildId: string,
  userId: string,
  ticketId: string,
  assigneeId: string | null,
): Promise<DomainResult> {
  if (assigneeId !== null && !IdSchema.safeParse(assigneeId).success) {
    return {
      ok: false,
      status: 400,
      error: "Enter the Discord user ID of the staff member to assign.",
    };
  }
  const result = await assignTicketViaRpc(
    guildId,
    userId,
    ticketId,
    assigneeId,
  );
  if (!result.ok) return ticketFailure(result.error);

  await recordAudit({
    guildId,
    userId,
    action: assigneeId
      ? "dashboard.ticket.assign"
      : "dashboard.ticket.unassign",
    targetId: ticketId,
    targetType: "ticket",
    changes: { assigneeId },
  });
  return {
    ok: true,
    success: assigneeId ? "Ticket assigned." : "Ticket released.",
  };
}

export async function claimTicket(
  guildId: string,
  userId: string,
  ticketId: string,
  unclaim: boolean,
): Promise<DomainResult> {
  const result = await claimTicketViaRpc(guildId, userId, ticketId, unclaim);
  if (!result.ok) return ticketFailure(result.error);

  await recordAudit({
    guildId,
    userId,
    action: unclaim ? "dashboard.ticket.unclaim" : "dashboard.ticket.claim",
    targetId: ticketId,
    targetType: "ticket",
  });
  return {
    ok: true,
    success: unclaim ? "Ticket released." : "Ticket claimed.",
  };
}
