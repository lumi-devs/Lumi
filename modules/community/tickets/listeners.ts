import type { ListenerDefinition, ModuleServices } from "@lumi/module-kit";
import { Events, type Message } from "discord.js";
import { applyAutoTags } from "./autotags.js";
import { getTicketsConfig, isTicketsModuleEnabled } from "./config.js";
import {
  archiveMessage,
  findTicketByChannel,
  invalidateTicketChannelCache,
} from "./repository.js";
import { reopenTicket } from "./ticket-service.js";

export const ticketMessageListener: ListenerDefinition = {
  event: Events.MessageCreate,
  async handler(message: Message, services: ModuleServices) {
    if (!message.guild) return;
    if (!isTicketsModuleEnabled(services, message.guild.id)) return;
    if (!message.channel.isThread()) return;

    let ticket = await findTicketByChannel(services, message.channel.id);
    if (!ticket || ticket.guildId !== message.guild.id) return;

    let config: Awaited<ReturnType<typeof getTicketsConfig>> | null = null;
    if (ticket.status === "closed") {
      config = await getTicketsConfig(services, message.guild.id);
      if (
        !config.reopenOnUserMessage ||
        message.author.bot ||
        message.author.id !== ticket.userId
      ) {
        return;
      }
      const reopened = await reopenTicket(services, message.guild, ticket);
      if (!reopened) return;
      ticket = reopened;
    }
    if (ticket.status !== "open") return;

    await archiveMessage(services, ticket.id, {
      id: message.id,
      content: message.content,
      author: message.author,
      member: message.member ?? null,
      createdAt: message.createdAt,
      attachments: message.attachments,
    });

    if (!message.author.bot) {
      await services.db.tickets
        .updateTicket(ticket.id, { lastActivityAt: new Date() })
        .catch(() => undefined);
      if (ticket.userId !== message.author.id && !ticket.firstResponseAt) {
        await services.db.tickets
          .recordFirstResponse(ticket.id, message.author.id, message.createdAt)
          .catch(() => undefined);
        await invalidateTicketChannelCache(services, ticket.channelId);
      }
      config ??= await getTicketsConfig(services, message.guild.id);
      await applyAutoTags(
        services,
        config,
        ticket,
        message.channel,
        message.content,
      ).catch(() => undefined);
    }
  },
};

/**
 * Closes the ticket row when its thread disappears (deleted by hand, or lost to
 * a permission purge). Without this the row stays `status: "open"` forever and
 * keeps counting toward `maxOpenPerUser` and the category limits. No transcript
 * is produced: there is nothing left to archive.
 */
/** Minimal channel shape shared by text channels and threads. */
interface DeletableChannel {
  readonly id: string;
  readonly guild: { readonly id: string } | null;
}

async function closeOrphanedTicket(
  channel: DeletableChannel,
  services: ModuleServices,
): Promise<void> {
  const guild = channel.guild;
  if (!guild) return;
  if (!isTicketsModuleEnabled(services, guild.id)) return;

  const result = await services.db.tickets
    .closeTicketByChannel(channel.id, {
      status: "closed",
      closedBy: "system",
      closedAt: new Date(),
      closeReason: "Ticket thread deleted",
    })
    .catch(() => null);
  if (!result || result.count === 0) return;
  await invalidateTicketChannelCache(services, channel.id);
  services.observability?.logger?.info?.("tickets orphaned thread closed", {
    guildId: guild.id,
    channelId: channel.id,
  });
}

export const ticketThreadDeleteListener: ListenerDefinition = {
  event: Events.ThreadDelete,
  async handler(thread: DeletableChannel, services: ModuleServices) {
    await closeOrphanedTicket(thread, services);
  },
};

export const ticketChannelDeleteListener: ListenerDefinition = {
  event: Events.ChannelDelete,
  async handler(channel: DeletableChannel, services: ModuleServices) {
    await closeOrphanedTicket(channel, services);
  },
};
