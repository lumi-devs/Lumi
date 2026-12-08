import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { ticketThreadDeleteListener } from "../listeners.ts";
import type { TicketRecord } from "../repository.ts";
import { closeTicket } from "../ticket-service.ts";

const ticket: TicketRecord = {
  id: "ticket-1",
  guildId: "guild-1",
  categoryId: null,
  channelId: "channel-1",
  userId: "opener-1",
  status: "open",
  claimedBy: null,
  claimedAt: null,
  firstResponseAt: null,
  firstResponseBy: null,
  priority: "normal",
  subject: null,
  closeReason: null,
  closedBy: null,
  closedAt: null,
  transcriptUrl: null,
  feedback: null,
  feedbackComment: null,
  lastActivityAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
};

const client = {
  channels: { fetch: async () => null },
  user: { id: "bot-1" },
} as never;

describe("ticket close state transition", () => {
  it("returns without side effects when the CAS loses", async () => {
    const closeTicketIfOpen = vi.fn(async () => ({ count: 0 }));
    const closedRow = { ...ticket, status: "closed", closedBy: "staff-2" };
    const findTicketById = vi.fn(async () => closedRow);
    const updateTicketWithCategory = vi.fn();
    const listMessages = vi.fn();
    const services = createMockModuleServices({
      client,
      db: {
        tickets: {
          closeTicketIfOpen,
          findTicketById,
          listMessages,
          updateTicketWithCategory,
        } as never,
      },
    });

    const outcome = await closeTicket(
      services,
      null,
      ticket,
      "staff-1",
      "duplicate",
    );

    expect(closeTicketIfOpen).toHaveBeenCalledWith(
      "ticket-1",
      expect.objectContaining({ status: "closed", closedBy: "staff-1" }),
    );
    expect(outcome.closed).toBe(false);
    expect(outcome.ticket.closedBy).toBe("staff-2");
    expect(listMessages).not.toHaveBeenCalled();
    expect(updateTicketWithCategory).not.toHaveBeenCalled();
  });
});

describe("orphaned ticket thread", () => {
  it("closes the row when its thread is deleted", async () => {
    const closeTicketByChannel = vi.fn(async () => ({ count: 1 }));
    const services = createMockModuleServices({
      db: { tickets: { closeTicketByChannel } as never },
    });

    await (
      ticketThreadDeleteListener.handler as unknown as (
        thread: unknown,
        services: unknown,
      ) => Promise<void>
    )(
      { id: "channel-1", guild: { id: "guild-1" } } as never,
      services,
    );

    expect(closeTicketByChannel).toHaveBeenCalledWith(
      "channel-1",
      expect.objectContaining({ status: "closed", closedBy: "system" }),
    );
  });
});
