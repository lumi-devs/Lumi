import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { TicketsConfigSchema } from "../config.ts";
import { decideInactivityAction } from "../inactivity.ts";
import type { TicketRecord } from "../repository.ts";
import { reopenTicket } from "../ticket-service.ts";

const now = new Date("2026-12-09T12:00:00Z");
const hour = 60 * 60_000;

function ticket(overrides: Partial<TicketRecord> = {}): TicketRecord {
  return {
    id: "ticket-1",
    guildId: "guild-1",
    categoryId: null,
    category: null,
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
    lastActivityAt: new Date(now.getTime() - 5 * hour),
    createdAt: new Date(now.getTime() - 10 * hour),
    updatedAt: now,
    ...overrides,
  };
}

describe("ticket inactivity decisions", () => {
  const decision = {
    closeAfterMs: 6 * hour,
    warningBeforeMs: 1 * hour,
    awaitingUser: false,
  };

  it("warns one hour before closing and closes at the threshold", () => {
    expect(
      decideInactivityAction(
        ticket({ lastActivityAt: new Date(now.getTime() - 5 * hour) }),
        now,
        decision,
      ),
    ).toBe("warn");
    expect(
      decideInactivityAction(
        ticket({ lastActivityAt: new Date(now.getTime() - 6 * hour) }),
        now,
        decision,
      ),
    ).toBe("close");
  });

  it("does not repeat a warning for the same activity timestamp", () => {
    const last = now.getTime() - 5 * hour;
    expect(
      decideInactivityAction(
        ticket({ lastActivityAt: new Date(last) }),
        now,
        { ...decision, warnedForActivityAtMs: last },
      ),
    ).toBeNull();
  });

  it("skips both steps when the last message is staff waiting on the opener", () => {
    expect(
      decideInactivityAction(
        ticket({ lastActivityAt: new Date(now.getTime() - 7 * hour) }),
        now,
        { ...decision, awaitingUser: true },
      ),
    ).toBeNull();
  });

  it("leaves fresh tickets alone", () => {
    expect(
      decideInactivityAction(
        ticket({ lastActivityAt: new Date(now.getTime() - hour) }),
        now,
        decision,
      ),
    ).toBeNull();
  });
});

describe("ticket reopen", () => {
  it("transitions a closed ticket back to open and restarts its SLA cycle", async () => {
    const closed = ticket({
      status: "closed",
      closedBy: "system",
      closedAt: now,
      closeReason: "Inactive",
    });
    const findTicketById = vi.fn(async () => closed);
    const updateTicket = vi.fn(async () => ({ ...closed, status: "open" }));
    const services = createMockModuleServices({
      moduleName: "tickets",
      moduleConfig: {
        read: async () =>
          TicketsConfigSchema.parse({
            slaEnabled: true,
            slaTargets: {
              urgent: { firstResponseMinutes: 15, resolutionMinutes: 120 },
            },
          }),
      },
      db: {
        tickets: { findTicketById, updateTicket } as never,
      },
      client: { channels: { fetch: async () => null } as never },
    });

    const reopened = await reopenTicket(services, null, closed, now);

    expect(reopened?.status).toBe("open");
    expect(updateTicket).toHaveBeenCalledWith(
      "ticket-1",
      expect.objectContaining({
        status: "open",
        closedBy: null,
        closedAt: null,
        closeReason: null,
      }),
    );
    const sla = await services.data
      .guild("guild-1")
      .get<{ priority: string; startedAt: number }>("sla:ticket-1");
    expect(sla?.priority).toBe("normal");
    expect(sla?.startedAt).toBe(now.getTime());
  });

  it("does not reopen a ticket that is already open", async () => {
    const updateTicket = vi.fn();
    const services = createMockModuleServices({
      moduleName: "tickets",
      db: {
        tickets: {
          findTicketById: async () => ticket(),
          updateTicket,
        } as never,
      },
      client: { channels: { fetch: async () => null } as never },
    });

    expect(await reopenTicket(services, null, ticket(), now)).toBeNull();
    expect(updateTicket).not.toHaveBeenCalled();
  });
});
