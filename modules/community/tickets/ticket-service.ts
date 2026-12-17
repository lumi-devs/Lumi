import type { ModuleServices } from "@lumi/module-kit";
import { withKeyLock } from "@lumi/module-kit";
import {
  cardCreateOptions,
  createActionButton,
  makeCard,
  makeSuccessCard,
  makeWarningCard,
  row,
} from "@lumi/ui";
import { ButtonStyle, type Guild, type ThreadChannel } from "discord.js";
import { isTicketStaff } from "./access.js";
import { getTicketsConfig } from "./config.js";
import {
  TicketReopenLockPrefix,
  TicketsModuleName,
} from "./constants.js";
import { decideInactivityAction } from "./inactivity.js";
import { feedbackEnabledFor } from "./policy.js";
import {
  archiveMessages,
  findCategory,
  findTicketById,
  invalidateTicketChannelCache,
  listTicketMessages,
  listTicketNotes,
  type TicketRecord,
} from "./repository.js";
import { TicketIds } from "./routing.js";
import { clearTicketSla, ensureTicketSla } from "./sla.js";
import {
  deleteTranscriptFile,
  type TranscriptFileResult,
  uploadTranscript,
  writeTranscriptFile,
} from "./transcript.js";
import { validateCloseReason } from "./validation.js";

const ArchivePageSize = 100;
const ArchiveMaxPages = 50;

export async function resolveThread(
  services: ModuleServices,
  guild: Guild | null,
  channelId: string,
): Promise<ThreadChannel | null> {
  if (guild) {
    const cached = guild.channels.cache.get(channelId);
    if (cached?.isThread()) return cached;
    const fetched = await guild.channels.fetch(channelId).catch(() => null);
    if (fetched?.isThread()) return fetched;
    return null;
  }
  const channel = await services.client.channels
    .fetch(channelId)
    .catch(() => null);
  return channel?.isThread() ? channel : null;
}

/**
 * Fetches any messages missing from the archive, one page at a time. Each page
 * is inserted with a single `createMany` (see `repository.archiveMessages`).
 */
export async function archiveThreadMessages(
  services: ModuleServices,
  ticket: TicketRecord,
  thread: ThreadChannel,
): Promise<number> {
  let before: string | undefined;
  let archived = 0;
  for (let page = 0; page < ArchiveMaxPages; page += 1) {
    const batch = await thread.messages
      .fetch({ limit: ArchivePageSize, ...(before ? { before } : {}) })
      .catch(() => null);
    if (!batch || batch.size === 0) break;
    const messages = [...batch.values()];
    archived += await archiveMessages(
      services,
      ticket.id,
      messages.map((message) => ({
        id: message.id,
        content: message.content,
        author: message.author,
        member: message.member ?? null,
        createdAt: message.createdAt,
        attachments: message.attachments,
      })),
    );
    before = messages[messages.length - 1]?.id;
    if (!before || messages.length < ArchivePageSize) break;
  }
  return archived;
}

async function sendFeedbackPrompt(
  thread: ThreadChannel | null,
  ticket: TicketRecord,
): Promise<void> {
  if (!thread) return;
  const buttons = [1, 2, 3, 4, 5].map((rating) =>
    createActionButton({
      customId: TicketIds.feedback(ticket.id, rating),
      label: String(rating),
      emoji:
        rating === 1
          ? "😞"
          : rating === 2
            ? "🙁"
            : rating === 3
              ? "😐"
              : rating === 4
                ? "🙂"
                : "😄",
      style: ButtonStyle.Secondary,
    }),
  );
  const card = makeCard(
    "info",
    "Rate this ticket",
    [
      {
        rows: [
          "Use the buttons below to score how this ticket was handled.",
        ],
      },
    ],
    {
      subtitle: `<@${ticket.userId}> · ${ticket.category?.name ?? "Support ticket"}`,
      statusBadge: { status: "closed", label: "Closed" },
      footer: "One rating per ticket. Staff see the score.",
      separatorAboveActionRows: true,
      actionRows: [row(...buttons)],
    },
  );
  await thread.send(cardCreateOptions(card)).catch(() => undefined);
}

export type CloseTicketOutcome =
  | {
      closed: true;
      ticket: TicketRecord;
      transcript: TranscriptFileResult | null;
      transcriptUrl: string | null;
      threadArchived: boolean;
    }
  | { closed: false; ticket: TicketRecord };

export async function closeTicket(
  services: ModuleServices,
  guild: Guild | null,
  ticket: TicketRecord,
  actorId: string,
  rawReason: string | null | undefined,
): Promise<CloseTicketOutcome> {
  const config = await getTicketsConfig(services, ticket.guildId);
  const reason = validateCloseReason(rawReason);
  const closedAt = new Date();

  // Claim the open→closed transition before touching Discord or the disk. A
  // concurrent manual close, another replica's close, or the auto-close sweep
  // loses this update and bails without a second transcript or feedback prompt.
  const claim = await services.db.tickets.closeTicketIfOpen(ticket.id, {
    status: "closed",
    closedBy: actorId,
    closedAt,
    closeReason: reason,
  });
  if (claim.count === 0) {
    const current = await findTicketById(services, ticket.id);
    return { closed: false, ticket: current ?? ticket };
  }

  await clearTicketSla(services, ticket.guildId, ticket.id).catch(
    () => undefined,
  );

  const thread = await resolveThread(services, guild, ticket.channelId);
  if (thread) await archiveThreadMessages(services, ticket, thread).catch(() => 0);

  const messages = await listTicketMessages(services, ticket.id);
  const notes = await listTicketNotes(services, ticket.id);
  const closedTicket: TicketRecord = {
    ...ticket,
    status: "closed",
    closedBy: actorId,
    closedAt,
    closeReason: reason,
  };

  let transcript: TranscriptFileResult | null = null;
  try {
    transcript = await writeTranscriptFile(ticket.guildId, ticket.id, {
      ticket: closedTicket,
      guild,
      messages,
      notes,
    });
  } catch (error) {
    services.observability?.logger?.warn?.("tickets transcript write failed", {
      guildId: ticket.guildId,
      ticketId: ticket.id,
      error,
    });
  }

  let transcriptUrl: string | null = null;
  if (transcript) {
    transcriptUrl = await uploadTranscript(
      services,
      config,
      closedTicket,
      transcript,
    ).catch((error) => {
      services.observability?.logger?.warn?.("tickets transcript upload failed", {
        guildId: ticket.guildId,
        ticketId: ticket.id,
        error,
      });
      return null;
    });
  }

  const updated = (await services.db.tickets.updateTicketWithCategory(
    ticket.id,
    { transcriptUrl },
  )) as TicketRecord;
  await invalidateTicketChannelCache(services, updated.channelId);

  if (feedbackEnabledFor(config, updated.category)) {
    await sendFeedbackPrompt(thread, updated);
  }

  if (thread) {
    if (!config.reopenOnUserMessage) {
      await thread.setLocked(true, reason).catch(() => undefined);
    }
    await thread.setArchived(true, reason).catch(() => undefined);
  }

  return {
    closed: true,
    ticket: updated,
    transcript,
    transcriptUrl,
    threadArchived: Boolean(thread),
  };
}

export async function sweepExpiredClosedTickets(
  services: ModuleServices,
  now = new Date(),
): Promise<number> {
  const guilds = (await services.db.tickets
    .listClosedTicketGuildIds()
    .catch(() => [])) as Array<{ guildId: string }>;

  let deleted = 0;
  for (const { guildId } of guilds) {
    if (!services.modules.isEnabled(guildId, TicketsModuleName)) continue;
    const config = await getTicketsConfig(services, guildId);
    if (config.retentionDays <= 0) continue;

    const before = new Date(
      now.getTime() - config.retentionDays * 24 * 60 * 60_000,
    );
    const rows = (await services.db.tickets
      .listExpiredClosedTickets(guildId, before)
      .catch(() => [])) as Array<{ id: string }>;
    if (rows.length === 0) continue;

    for (const row of rows) {
      await clearTicketSla(services, guildId, row.id).catch(() => undefined);
      await deleteTranscriptFile(guildId, row.id);
    }
    await services.db.tickets
      .deleteTickets(rows.map((row) => row.id))
      .catch((error) => {
        services.observability?.logger?.warn?.(
          "tickets retention delete failed",
          { guildId, error },
        );
      });
    deleted += rows.length;
  }
  return deleted;
}

const inactivityWarningKey = (ticketId: string): string =>
  `inactivity:warn:${ticketId}`;

function activityTime(ticket: TicketRecord): number {
  const time = new Date(ticket.lastActivityAt).getTime();
  return Number.isFinite(time) ? time : 0;
}

async function lastMessageAwaitsUser(
  services: ModuleServices,
  guild: Guild | null,
  ticket: TicketRecord,
  config: Awaited<ReturnType<typeof getTicketsConfig>>,
): Promise<boolean> {
  if (!guild) return false;
  const messages = await listTicketMessages(services, ticket.id);
  const last = messages.at(-1);
  if (!last || last.authorId === ticket.userId) return false;

  const member =
    guild.members.cache.get(last.authorId) ??
    (await guild.members.fetch(last.authorId).catch(() => null));
  if (!member || member.user.bot) return false;

  const category = ticket.category
    ? ticket.category
    : ticket.categoryId
      ? await findCategory(services, ticket.guildId, ticket.categoryId)
      : null;
  return isTicketStaff(
    services,
    {
      guildId: ticket.guildId,
      guildOwnerId: guild.ownerId,
      userId: last.authorId,
      roleIds: [...member.roles.cache.keys()],
      channelId: ticket.channelId,
      memberPermissions: member.permissions,
    },
    config,
    category?.staffRoleIds ?? [],
  );
}

/**
 * Reopens a closed ticket when its opener replies. The distributed lock makes
 * the status transition single-winner across replicas; the thread is unlocked
 * and unarchived before the confirmation card is posted.
 */
export async function reopenTicket(
  services: ModuleServices,
  guild: Guild | null,
  ticket: TicketRecord,
  now = new Date(),
): Promise<TicketRecord | null> {
  return withKeyLock(
    services,
    `${TicketReopenLockPrefix}${ticket.id}`,
    async () => {
    const current = await findTicketById(services, ticket.id);
    if (current?.status !== "closed") return null;

    const updated: TicketRecord = {
      ...current,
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

    const config = await getTicketsConfig(services, ticket.guildId);
    await ensureTicketSla(services, updated, config, {
      startedAt: now,
      resetNotifications: true,
    }).catch(() => undefined);

    const thread = await resolveThread(services, guild, ticket.channelId);
    if (thread) {
      await thread.setLocked(false).catch(() => undefined);
      await thread.setArchived(false, "Ticket reopened by the opener").catch(
        () => undefined,
      );
      const card = makeSuccessCard(
        "Ticket reopened",
        "The opener replied after this ticket closed. Staff can pick it up again.",
        { footer: `Ticket ${ticket.id}` },
      );
      await thread.send(cardCreateOptions(card)).catch(() => undefined);
    }

    return updated;
  });
}

export async function sweepInactiveTickets(
  services: ModuleServices,
  now = new Date(),
): Promise<number> {
  const guilds = (await services.db.tickets
    .listOpenTicketGuildIds()
    .catch(() => [])) as Array<{ guildId: string }>;

  let closed = 0;
  for (const { guildId } of guilds) {
    if (!services.modules.isEnabled(guildId, TicketsModuleName)) continue;
    const config = await getTicketsConfig(services, guildId);
    if (!config.autoCloseEnabled) continue;

    const rows = (await services.db.tickets
      .listOpenTickets(guildId)
      .catch(() => [])) as TicketRecord[];
    if (rows.length === 0) continue;

    const guild = await services.client.guilds.fetch(guildId).catch(() => null);
    const store = services.data.guild(guildId);
    const closeAfterMs = config.autoCloseMinutes * 60_000;
    const warningBeforeMs = config.autoCloseWarningMinutes * 60_000;
    const closes: TicketRecord[] = [];
    let warned = 0;

    for (const ticket of rows) {
      const lastActivityAtMs = activityTime(ticket);
      const warnedFor = await store.get<number>(
        inactivityWarningKey(ticket.id),
      );
      const baseline = decideInactivityAction(ticket, now, {
        closeAfterMs,
        warningBeforeMs,
        awaitingUser: false,
        warnedForActivityAtMs: warnedFor,
      });
      if (!baseline) continue;

      const awaitingUser = await lastMessageAwaitsUser(
        services,
        guild,
        ticket,
        config,
      );
      const action = decideInactivityAction(ticket, now, {
        closeAfterMs,
        warningBeforeMs,
        awaitingUser,
        warnedForActivityAtMs: warnedFor,
      });
      if (action === "close") {
        closes.push(ticket);
        continue;
      }
      if (action !== "warn" || warned >= 50) continue;

      const thread = await resolveThread(services, guild, ticket.channelId);
      if (!thread) continue;
      const card = makeWarningCard(
        "Ticket will close soon",
        [
          {
            rows: [
              "There has been no activity in this ticket for a while.",
              {
                label: "Auto-close",
                value: `<t:${Math.floor((lastActivityAtMs + closeAfterMs) / 1000)}:R>`,
              },
              "Send a message to keep it open.",
            ],
          },
        ],
        { footer: `Ticket ${ticket.id}` },
      );
      const sent = await thread
        .send(cardCreateOptions(card))
        .then(() => true)
        .catch(() => false);
      if (!sent) continue;
      await store.set(inactivityWarningKey(ticket.id), lastActivityAtMs);
      warned += 1;
    }

    for (const ticket of closes.slice(0, 50)) {
      try {
        const result = await closeTicket(
          services,
          guild,
          ticket,
          "system",
          "Closed automatically due to inactivity",
        );
        if (result.closed) closed += 1;
      } catch (error) {
        services.observability?.logger?.warn?.("tickets auto-close failed", {
          guildId,
          ticketId: ticket.id,
          error,
        });
      }
    }
  }
  return closed;
}
