import type { ModuleServices } from "@lumi/module-kit";
import { cardCreateOptions, makeInfoCard, makeSuccessCard } from "@lumi/ui";
import {
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  MessageFlags,
} from "discord.js";
import { PriorityEmoji } from "../constants.js";
import {
  closeCancelledCard,
  closeConfirmCard,
  ticketClosedCard,
} from "../panel.js";
import { claimingEnabledFor } from "../policy.js";
import { updateTicketPriority } from "../priority.js";
import {
  invalidateTicketChannelCache,
  type TicketRecord,
} from "../repository.js";
import { closeTicket, resolveThread } from "../ticket-service.js";
import { canCloseTicket, isPriority } from "../validation.js";
import { replyCard, replyError, requireTicketAccess } from "./shared.js";

async function finishClose(
  interaction: ChatInputCommandInteraction | ButtonInteraction,
  services: ModuleServices,
  ticket: TicketRecord,
  actorId: string,
  reason: string | null,
): Promise<void> {
  try {
    const result = await closeTicket(
      services,
      interaction.guild,
      ticket,
      actorId,
      reason,
    );
    if (!result.closed) {
      await replyCard(
        interaction as ChatInputCommandInteraction,
        makeInfoCard(
          "Ticket already closed",
          "Someone closed this ticket first. Nothing else changed.",
        ),
      );
      return;
    }
    await replyCard(
      interaction as ChatInputCommandInteraction,
      ticketClosedCard(result, actorId),
    );
  } catch (error) {
    services.observability?.logger?.error?.("tickets close failed", {
      guildId: ticket.guildId,
      ticketId: ticket.id,
      error,
    });
    await replyError(
      interaction,
      "Close failed",
      "The ticket could not be fully closed. Check that I can manage this thread and write to the transcript channel, then run `/ticket close` again.",
    );
  }
}

export async function closeCurrentTicket(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const targetId = interaction.options.getString("ticket")?.trim() || undefined;
  const context = await requireTicketAccess(
    interaction,
    services,
    // Closing by id also covers orphaned tickets whose thread is gone, so it is
    // a staff-only lookup rather than a thread-context command.
    targetId ? { staffOnly: true, ticketId: targetId } : {},
  );
  if (!context) return;
  const validation = canCloseTicket(
    context.ticket,
    interaction.user.id,
    context.access.isStaff,
  );
  if (!validation.ok) {
    await replyError(interaction, "Cannot close ticket", validation.reason);
    return;
  }

  const reason = interaction.options.getString("reason")?.trim() || null;
  if (!reason) {
    await replyCard(
      interaction,
      closeConfirmCard(context.ticket, context.config.reopenOnUserMessage),
    );
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await finishClose(
    interaction,
    services,
    context.ticket,
    interaction.user.id,
    reason,
  );
}

export async function confirmCloseTicket(
  interaction: ButtonInteraction,
  services: ModuleServices,
  ticketId: string,
): Promise<void> {
  const context = await requireTicketAccess(
    interaction as unknown as ChatInputCommandInteraction,
    services,
    { ticketId },
  );
  if (!context) return;
  const validation = canCloseTicket(
    context.ticket,
    interaction.user.id,
    context.access.isStaff,
  );
  if (!validation.ok) {
    await replyError(interaction, "Cannot close ticket", validation.reason);
    return;
  }
  await interaction.deferUpdate();
  await finishClose(
    interaction,
    services,
    context.ticket,
    interaction.user.id,
    null,
  );
}

export async function cancelCloseTicket(
  interaction: ButtonInteraction,
): Promise<void> {
  await interaction
    .update(cardCreateOptions(closeCancelledCard()) as never)
    .catch(() => undefined);
}

export async function claimTicket(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  unclaim = false,
): Promise<void> {
  const context = await requireTicketAccess(interaction, services, {
    staffOnly: true,
    openOnly: true,
  });
  if (!context) return;
  const current = context.ticket.claimedBy;
  if (unclaim) {
    if (!current) {
      await replyCard(
        interaction,
        makeInfoCard("Not Claimed", "This ticket is not currently claimed."),
      );
      return;
    }
    if (current !== interaction.user.id && !context.access.isAdmin) {
      await replyError(
        interaction,
        "Claimed by someone else",
        `Only <@${current}> or an admin can unclaim this ticket.`,
      );
      return;
    }
    const released = context.access.isAdmin
      ? await services.db.tickets.releaseTicketIfClaimed(context.ticket.id)
      : await services.db.tickets.releaseTicketIfClaimedBy(
          context.ticket.id,
          interaction.user.id,
        );
    if (released.count === 0) {
      await replyCard(
        interaction,
        makeInfoCard(
          "Claim Changed",
          "This ticket is no longer claimed by you. Try again.",
        ),
      );
      return;
    }
    await invalidateTicketChannelCache(services, context.ticket.channelId);
    await replyCard(
      interaction,
      makeSuccessCard("Ticket Unclaimed", "This ticket is now unclaimed."),
    );
    return;
  }

  if (!claimingEnabledFor(context.ticket.category)) {
    await replyError(
      interaction,
      "Claiming disabled",
      "Claiming is disabled for this category. An administrator can enable it with `/ticket category edit`.",
    );
    return;
  }

  if (current === interaction.user.id) {
    await replyCard(
      interaction,
      makeInfoCard("Already claimed", "You already claimed this ticket."),
    );
    return;
  }
  if (current && !context.access.isAdmin) {
    await replyError(
      interaction,
      "Already claimed",
      `This ticket is already claimed by <@${current}>.`,
    );
    return;
  }
  const claimed = context.access.isAdmin
    ? await services.db.tickets.claimTicketAsAdmin(
        context.ticket.id,
        interaction.user.id,
        new Date(),
      )
    : await services.db.tickets.claimTicketIfUnclaimed(
        context.ticket.id,
        interaction.user.id,
        new Date(),
      );
  if (claimed.count === 0) {
    await replyError(
      interaction,
      "Already claimed",
      "This ticket was claimed by someone else. Refresh the thread and try again.",
    );
    return;
  }
  await invalidateTicketChannelCache(services, context.ticket.channelId);
  await replyCard(
    interaction,
    makeSuccessCard("Ticket Claimed", `You are now handling this ticket.`),
  );
}

export async function setPriority(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const context = await requireTicketAccess(interaction, services, {
    staffOnly: true,
    openOnly: true,
  });
  if (!context) return;
  const value = interaction.options.getString("level", true);
  if (!isPriority(value)) {
    await replyError(
      interaction,
      "Invalid priority",
      "Choose low, normal, high, or urgent.",
    );
    return;
  }
  await updateTicketPriority(
    services,
    context.ticket,
    value,
    context.config,
  );
  await replyCard(
    interaction,
    makeSuccessCard(
      "Priority Updated",
      `${PriorityEmoji[value]} Priority set to **${value}**.`,
    ),
  );
}

export async function addNote(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const context = await requireTicketAccess(interaction, services, {
    staffOnly: true,
  });
  if (!context) return;
  const content = interaction.options.getString("content", true).trim();
  if (!content) {
    await replyError(
      interaction,
      "Empty note",
      "Write a note before saving it.",
    );
    return;
  }
  await services.db.tickets.createNote({
    ticketId: context.ticket.id,
    authorId: interaction.user.id,
    content: content.slice(0, 2000),
  });
  await replyCard(
    interaction,
    makeSuccessCard(
      "Note Saved",
      "The note is included in the ticket transcript.",
    ),
  );
}

export async function changeMember(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  add: boolean,
): Promise<void> {
  const context = await requireTicketAccess(interaction, services, {
    staffOnly: true,
    openOnly: true,
  });
  if (!context) return;
  const target = interaction.options.getUser("user", true);
  if (!add && target.id === context.ticket.userId) {
    await replyError(
      interaction,
      "Cannot remove the opener",
      "The ticket opener cannot be removed from their own ticket.",
    );
    return;
  }
  const guild = interaction.guild;
  const thread = await resolveThread(services, guild, context.ticket.channelId);
  if (!thread) {
    await replyError(
      interaction,
      "Thread missing",
      "The ticket thread no longer exists. Close the ticket row with `/ticket close ticket:<id>`.",
    );
    return;
  }
  if (add) {
    await thread.members.add(target.id).catch(() => undefined);
  } else {
    await thread.members.remove(target.id).catch(() => undefined);
  }
  await replyCard(
    interaction,
    makeSuccessCard(
      add ? "Member Added" : "Member Removed",
      `<@${target.id}> ${add ? "can now see" : "can no longer see"} this ticket.`,
    ),
  );
}
