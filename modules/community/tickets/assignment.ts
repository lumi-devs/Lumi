import type { ModuleServices } from "@lumi/module-kit";
import { withKeyLock } from "@lumi/module-kit";
import type { Guild } from "discord.js";
import { resolveStaffThreadMemberIds } from "./access.js";
import type { TicketsConfig } from "./config.js";
import {
  type AssignmentMode,
  TicketAssignLockPrefix,
} from "./constants.js";
import {
  invalidateTicketChannelCache,
  type TicketRecord,
} from "./repository.js";

export const AssignmentCursorKey = "assign:cursor";

/**
 * Chooses the next assignee. Round-robin continues after the stored cursor.
 * Least-open picks the member with the fewest open tickets and rotates among
 * ties so two equally idle staff do not always get the same ticket.
 */
export function pickAssignee(
  candidates: readonly string[],
  cursor: string | null,
  openCounts: ReadonlyMap<string, number>,
  mode: AssignmentMode,
): string | null {
  if (candidates.length === 0) return null;

  if (mode === "round-robin") {
    const index = cursor === null ? -1 : candidates.indexOf(cursor);
    return candidates[(index + 1) % candidates.length] ?? null;
  }

  const minimum = Math.min(
    ...candidates.map((candidate) => openCounts.get(candidate) ?? 0),
  );
  const eligible = candidates.filter(
    (candidate) => (openCounts.get(candidate) ?? 0) === minimum,
  );
  if (eligible.length === 0) return null;
  const index = cursor === null ? -1 : eligible.indexOf(cursor);
  return eligible[(index + 1) % eligible.length] ?? null;
}

export async function autoAssignTicket(
  services: ModuleServices,
  guild: Guild,
  ticket: TicketRecord,
  config: TicketsConfig,
): Promise<string | null> {
  if (!config.autoAssignEnabled || !config.autoAssignRoleId) return null;

  const candidates = (
    await resolveStaffThreadMemberIds(guild, [config.autoAssignRoleId])
  )
    .filter((userId) => userId !== ticket.userId)
    .sort();
  if (candidates.length === 0) return null;

  return withKeyLock(
    services,
    `${TicketAssignLockPrefix}${ticket.guildId}`,
    async (): Promise<string | null> => {
      const store = services.data.guild(ticket.guildId);
      const cursor = await store.get<string>(AssignmentCursorKey);
      const openCounts = new Map<string, number>();
      if (config.autoAssignMode === "least-open") {
        const open = (await services.db.tickets
          .listOpenTickets(ticket.guildId)
          .catch(() => [])) as TicketRecord[];
        for (const row of open) {
          if (!row.claimedBy || row.id === ticket.id) continue;
          openCounts.set(
            row.claimedBy,
            (openCounts.get(row.claimedBy) ?? 0) + 1,
          );
        }
      }

      const assignee = pickAssignee(
        candidates,
        cursor,
        openCounts,
        config.autoAssignMode,
      );
      if (!assignee) return null;

      const claimed = await services.db.tickets.claimTicketIfUnclaimed(
        ticket.id,
        assignee,
        new Date(),
      );
      if (claimed.count === 0) return null;

      await store.set(AssignmentCursorKey, assignee);
      await invalidateTicketChannelCache(services, ticket.channelId);
      return assignee;
    },
  );
}
