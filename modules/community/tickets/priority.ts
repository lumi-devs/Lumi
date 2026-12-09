import type { ModuleServices } from "@lumi/module-kit";
import type { TicketsConfig } from "./config.js";
import type { Priority } from "./constants.js";
import {
  invalidateTicketChannelCache,
  type TicketRecord,
} from "./repository.js";
import { ensureTicketSla } from "./sla.js";

export const PriorityRank: Record<Priority, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

function timeOf(value: Date | string): number {
  const date = value instanceof Date ? value : new Date(value);
  const time = date.getTime();
  return Number.isFinite(time) ? time : 0;
}

/** Urgent first, then newest first within the same priority. */
export function sortTicketsByPriority<
  T extends { priority: string; createdAt: Date | string },
>(tickets: readonly T[]): T[] {
  return [...tickets].sort((left, right) => {
    const leftRank = PriorityRank[left.priority as Priority] ?? 99;
    const rightRank = PriorityRank[right.priority as Priority] ?? 99;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return timeOf(right.createdAt) - timeOf(left.createdAt);
  });
}

export async function updateTicketPriority(
  services: ModuleServices,
  ticket: TicketRecord,
  priority: Priority,
  config: TicketsConfig,
): Promise<TicketRecord> {
  await services.db.tickets.updateTicket(ticket.id, { priority });
  const updated: TicketRecord = { ...ticket, priority };
  await invalidateTicketChannelCache(services, ticket.channelId);
  await ensureTicketSla(services, updated, config);
  return updated;
}
