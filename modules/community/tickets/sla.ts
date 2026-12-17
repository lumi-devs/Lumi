import {
  type ModuleServices,
  mapWithConcurrency,
  withKeyLock,
} from "@lumi/module-kit";
import {
  cardCreateOptions,
  formatTimestamp,
  makeWarningCard,
} from "@lumi/ui";
import {
  getTicketsConfig,
  resolveSlaTarget,
  type TicketsConfig,
} from "./config.js";
import {
  type Priority,
  PriorityEmoji,
  TicketSlaLockPrefix,
  TicketsModuleName,
} from "./constants.js";
import type { TicketRecord } from "./repository.js";

export type SlaBreachType = "first_response" | "resolution";

export interface SlaRecord {
  ticketId: string;
  guildId: string;
  priority: string;
  startedAt: number;
  firstResponseDueAt: number | null;
  resolutionDueAt: number | null;
  firstResponseNotified: boolean;
  resolutionNotified: boolean;
  firstResponseBreachedAt: number | null;
  resolutionBreachedAt: number | null;
}

export const slaKey = (ticketId: string): string => `sla:${ticketId}`;

function minutesToMs(value: number): number | null {
  return value > 0 ? value * 60_000 : null;
}

export function buildSlaRecord(
  ticket: Pick<
    TicketRecord,
    "id" | "guildId" | "priority" | "createdAt"
  >,
  config: TicketsConfig,
  options: { startedAt?: Date } = {},
): SlaRecord {
  const target = resolveSlaTarget(config, ticket.priority);
  const startedAt = options.startedAt ?? new Date(ticket.createdAt);
  const firstResponseMs = minutesToMs(target.firstResponseMinutes);
  const resolutionMs = minutesToMs(target.resolutionMinutes);
  return {
    ticketId: ticket.id,
    guildId: ticket.guildId,
    priority: ticket.priority,
    startedAt: startedAt.getTime(),
    firstResponseDueAt:
      firstResponseMs === null ? null : startedAt.getTime() + firstResponseMs,
    resolutionDueAt:
      resolutionMs === null ? null : startedAt.getTime() + resolutionMs,
    firstResponseNotified: false,
    resolutionNotified: false,
    firstResponseBreachedAt: null,
    resolutionBreachedAt: null,
  };
}

/**
 * Reads the ticket's SLA state, creating or refreshing it when the priority or
 * lifecycle changed. Existing breach notifications are kept so escalating a
 * priority cannot spam the staff channel twice for the same breach type.
 */
export async function ensureTicketSla(
  services: ModuleServices,
  ticket: TicketRecord,
  config: TicketsConfig,
  options: { startedAt?: Date; resetNotifications?: boolean } = {},
): Promise<SlaRecord | null> {
  if (!config.slaEnabled) return null;
  const store = services.data.guild(ticket.guildId);
  const existing = await store.get<SlaRecord>(slaKey(ticket.id));

  if (
    existing &&
    existing.priority === ticket.priority &&
    options.startedAt === undefined
  ) {
    return existing;
  }

  const fresh = buildSlaRecord(ticket, config, options);
  if (existing && !options.resetNotifications) {
    fresh.firstResponseNotified = existing.firstResponseNotified;
    fresh.resolutionNotified = existing.resolutionNotified;
    fresh.firstResponseBreachedAt = existing.firstResponseBreachedAt;
    fresh.resolutionBreachedAt = existing.resolutionBreachedAt;
  }
  await store.set(slaKey(ticket.id), fresh);
  return fresh;
}

export async function clearTicketSla(
  services: ModuleServices,
  guildId: string,
  ticketId: string,
): Promise<void> {
  await services.data.guild(guildId).delete(slaKey(ticketId));
}

/** Returns the breach types that are due and not yet notified. */
export function evaluateSlaBreaches(
  ticket: Pick<TicketRecord, "status" | "firstResponseAt">,
  record: Pick<
    SlaRecord,
    "firstResponseDueAt" | "resolutionDueAt" | "firstResponseNotified" |
      "resolutionNotified"
  >,
  now: Date,
): SlaBreachType[] {
  const at = now.getTime();
  const breaches: SlaBreachType[] = [];
  if (
    record.firstResponseDueAt !== null &&
    !record.firstResponseNotified &&
    !ticket.firstResponseAt &&
    at >= record.firstResponseDueAt
  ) {
    breaches.push("first_response");
  }
  if (
    record.resolutionDueAt !== null &&
    !record.resolutionNotified &&
    ticket.status === "open" &&
    at >= record.resolutionDueAt
  ) {
    breaches.push("resolution");
  }
  return breaches;
}

function breachLabel(type: SlaBreachType): string {
  return type === "first_response" ? "First response" : "Resolution";
}

function breachDue(
  record: SlaRecord,
  type: SlaBreachType,
): number | null {
  return type === "first_response"
    ? record.firstResponseDueAt
    : record.resolutionDueAt;
}

async function postSlaNotice(
  services: ModuleServices,
  channelId: string,
  ticket: TicketRecord,
  record: SlaRecord,
  type: SlaBreachType,
): Promise<boolean> {
  const channel = await services.client.channels
    .fetch(channelId)
    .catch(() => null);
  const send = (
    channel as { send?: (payload: unknown) => Promise<unknown> } | null
  )?.send;
  if (!send) return false;

  const due = breachDue(record, type);
  const card = makeWarningCard(`${breachLabel(type)} SLA breached`, [
    {
      rows: [
        { label: "Ticket", value: `\`${ticket.id}\`` },
        { label: "Opened by", value: `<@${ticket.userId}>` },
        {
          label: "Priority",
          value: `${PriorityEmoji[ticket.priority as Priority] ?? "🔵"} ${ticket.priority}`,
        },
        ...(due !== null
          ? [
              {
                label: "Target",
                value: formatTimestamp(new Date(due), "R"),
              },
            ]
          : []),
        {
          label: "Category",
          value: ticket.category?.name ?? "No category",
        },
      ],
    },
  ], {
    subtitle: `Ticket ${ticket.id}`,
    footer:
      type === "first_response"
        ? "No staff response has been recorded yet."
        : "The resolution target has passed while the ticket is still open.",
  });

  await send.call(channel, cardCreateOptions(card));
  return true;
}

/**
 * Flags every due, unnotified SLA breach once. The per-ticket lock and the
 * persisted `*Notified` flags make repeated sweeps and multiple replicas safe.
 */
export async function sweepTicketSla(
  services: ModuleServices,
  now: Date = new Date(),
): Promise<number> {
  const guilds = (await services.db.tickets
    .listOpenTicketGuildIds()
    .catch(() => [])) as Array<{ guildId: string }>;
  let notified = 0;

  for (const { guildId } of guilds) {
    if (!services.modules.isEnabled(guildId, TicketsModuleName)) continue;
    const config = await getTicketsConfig(services, guildId);
    if (!config.slaEnabled || !config.slaStaffChannelId) continue;

    const tickets = (await services.db.tickets
      .listOpenTickets(guildId)
      .catch(() => [])) as TicketRecord[];

    const batch = tickets.slice(0, 100);
    if (batch.length === 0) continue;

    const store = services.data.guild(guildId);
    const existingMap = await store.getMany<SlaRecord>(
      batch.map((ticket) => slaKey(ticket.id)),
    );

    await mapWithConcurrency(batch, 5, async (ticket) => {
      const existing = existingMap.get(slaKey(ticket.id)) ?? null;
      const record =
        existing && existing.priority === ticket.priority
          ? existing
          : await ensureTicketSla(services, ticket, config);
      if (!record) return;
      if (evaluateSlaBreaches(ticket, record, now).length === 0) return;

      await withKeyLock(
        services,
        `${TicketSlaLockPrefix}${ticket.id}`,
        async () => {
          const current = await store.get<SlaRecord>(slaKey(ticket.id));
          if (!current) return;
          const breaches = evaluateSlaBreaches(ticket, current, now);
          if (breaches.length === 0) return;

          const next: SlaRecord = { ...current };
          let sentAny = false;
          for (const type of breaches) {
            const sent = await postSlaNotice(
              services,
              config.slaStaffChannelId as string,
              ticket,
              current,
              type,
            ).catch(() => false);
            if (!sent) continue;
            sentAny = true;
            notified += 1;
            if (type === "first_response") {
              next.firstResponseNotified = true;
              next.firstResponseBreachedAt = now.getTime();
            } else {
              next.resolutionNotified = true;
              next.resolutionBreachedAt = now.getTime();
            }
          }
          if (!sentAny) return;
          await store.set(slaKey(ticket.id), next);
        },
      ).catch((error) => {
        services.observability?.logger?.warn?.("tickets SLA sweep failed", {
          guildId,
          ticketId: ticket.id,
          error,
        });
      });
    });
  }
  return notified;
}
