import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { autoAssignTicket, pickAssignee } from "../assignment.ts";
import { TicketsConfigSchema } from "../config.ts";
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

function member(id: string) {
  return {
    id,
    user: { bot: false },
    roles: { cache: { some: () => true } },
  };
}

describe("ticket assignment rotation", () => {
  it("rotates round-robin after the stored cursor", () => {
    const candidates = ["a", "b", "c"];
    const empty = new Map<string, number>();
    expect(pickAssignee(candidates, null, empty, "round-robin")).toBe("a");
    expect(pickAssignee(candidates, "a", empty, "round-robin")).toBe("b");
    expect(pickAssignee(candidates, "b", empty, "round-robin")).toBe("c");
    expect(pickAssignee(candidates, "c", empty, "round-robin")).toBe("a");
  });

  it("picks the least-open staff member and rotates ties", () => {
    const candidates = ["a", "b", "c"];
    const counts = new Map([
      ["a", 3],
      ["b", 1],
      ["c", 1],
    ]);
    expect(pickAssignee(candidates, null, counts, "least-open")).toBe("b");
    expect(pickAssignee(candidates, "b", counts, "least-open")).toBe("c");
    expect(pickAssignee(candidates, "c", counts, "least-open")).toBe("b");
  });

  it("claims the ticket and advances the stored cursor", async () => {
    const claimTicketIfUnclaimed = vi.fn(async () => ({ count: 1 }));
    const services = createMockModuleServices({
      moduleName: "tickets",
      db: { tickets: { claimTicketIfUnclaimed } as never },
    });
    const guild = {
      id: "guild-1",
      ownerId: "owner-1",
      roles: {
        cache: new Map([
          [
            "role-1",
            { members: { values: () => [member("b"), member("a")] } },
          ],
        ]),
      },
    };
    const config = TicketsConfigSchema.parse({
      autoAssignEnabled: true,
      autoAssignRoleId: "role-1",
      autoAssignMode: "round-robin",
    });

    const first = await autoAssignTicket(
      services,
      guild as never,
      ticket("ticket-1"),
      config,
    );
    const second = await autoAssignTicket(
      services,
      guild as never,
      ticket("ticket-2"),
      config,
    );

    expect(first).toBe("a");
    expect(second).toBe("b");
    expect(claimTicketIfUnclaimed).toHaveBeenCalledTimes(2);
    expect(
      await services.data.guild("guild-1").get("assign:cursor"),
    ).toBe("b");
  });
});
