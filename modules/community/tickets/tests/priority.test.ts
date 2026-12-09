import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { TicketsConfigSchema } from "../config.ts";
import { sortTicketsByPriority, updateTicketPriority } from "../priority.ts";
import type { TicketRecord } from "../repository.ts";

const now = new Date("2026-12-09T12:00:00Z");

function ticket(id: string, overrides: Partial<TicketRecord> = {}): TicketRecord {
  return {
    id,
    guildId: "guild-1",
    categoryId: null,
    category: null,
    channelId: `channel-${id}`,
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
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("ticket priority ordering", () => {
  it("sorts urgent first and newest first within a priority", () => {
    const rows = [
      ticket("low", {
        priority: "low",
        createdAt: new Date(now.getTime() + 3_000),
      }),
      ticket("normal", { priority: "normal", createdAt: now }),
      ticket("urgent-old", {
        priority: "urgent",
        createdAt: new Date(now.getTime() - 1_000),
      }),
      ticket("urgent-new", {
        priority: "urgent",
        createdAt: new Date(now.getTime() + 1_000),
      }),
      ticket("high", { priority: "high", createdAt: now }),
    ];

    expect(sortTicketsByPriority(rows).map((row) => row.id)).toEqual([
      "urgent-new",
      "urgent-old",
      "high",
      "normal",
      "low",
    ]);
  });
});

describe("ticket priority persistence", () => {
  it("writes the priority and refreshes the SLA deadline", async () => {
    const updateTicket = vi.fn(async () => undefined);
    const services = createMockModuleServices({
      moduleName: "tickets",
      moduleConfig: {
        read: async () =>
          TicketsConfigSchema.parse({
            slaEnabled: true,
            slaTargets: {
              high: { firstResponseMinutes: 10, resolutionMinutes: 60 },
            },
          }),
      },
      db: { tickets: { updateTicket } as never },
    });
    const row = ticket("ticket-1", {
      createdAt: new Date(now.getTime() - 20 * 60_000),
    });

    const updated = await updateTicketPriority(services, row, "high", {
      ...TicketsConfigSchema.parse({}),
      slaEnabled: true,
      slaTargets: {
        low: { firstResponseMinutes: 480, resolutionMinutes: 2880 },
        normal: { firstResponseMinutes: 240, resolutionMinutes: 1440 },
        high: { firstResponseMinutes: 10, resolutionMinutes: 60 },
        urgent: { firstResponseMinutes: 15, resolutionMinutes: 120 },
      },
    });

    expect(updated.priority).toBe("high");
    expect(updateTicket).toHaveBeenCalledWith("ticket-1", { priority: "high" });
    const sla = await services.data
      .guild("guild-1")
      .get<{ priority: string; firstResponseDueAt: number }>("sla:ticket-1");
    expect(sla?.priority).toBe("high");
    expect(sla?.firstResponseDueAt).toBe(
      now.getTime() - 20 * 60_000 + 10 * 60_000,
    );
  });
});
