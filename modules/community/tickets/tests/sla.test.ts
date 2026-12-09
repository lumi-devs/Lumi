import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { TicketsConfigSchema } from "../config.ts";
import type { TicketRecord } from "../repository.ts";
import {
  buildSlaRecord,
  ensureTicketSla,
  evaluateSlaBreaches,
  type SlaRecord,
  slaKey,
  sweepTicketSla,
} from "../sla.ts";

const now = new Date("2026-12-09T12:00:00Z");

const config = TicketsConfigSchema.parse({
  slaEnabled: true,
  slaStaffChannelId: "111111111111111111",
  slaTargets: {
    low: { firstResponseMinutes: 480, resolutionMinutes: 2880 },
    normal: { firstResponseMinutes: 60, resolutionMinutes: 600 },
    high: { firstResponseMinutes: 30, resolutionMinutes: 300 },
    urgent: { firstResponseMinutes: 15, resolutionMinutes: 120 },
  },
});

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
    lastActivityAt: now,
    createdAt: new Date(now.getTime() - 2 * 60 * 60_000),
    updatedAt: now,
    ...overrides,
  };
}

describe("ticket SLA detection", () => {
  it("detects first-response and resolution breaches independently", () => {
    const record: SlaRecord = buildSlaRecord(ticket(), config);
    const early = evaluateSlaBreaches(ticket(), record, now);
    expect(early).toEqual(["first_response"]);

    const late = new Date(now.getTime() + 24 * 60 * 60_000);
    expect(evaluateSlaBreaches(ticket(), record, late)).toEqual([
      "first_response",
      "resolution",
    ]);
  });

  it("does not re-report a breach after its notification flag is set", () => {
    const record: SlaRecord = {
      ...buildSlaRecord(ticket(), config),
      firstResponseNotified: true,
      resolutionNotified: true,
    };
    expect(evaluateSlaBreaches(ticket(), record, now)).toEqual([]);
  });

  it("ignores a first response that was recorded in time", () => {
    const record: SlaRecord = buildSlaRecord(ticket(), config);
    expect(
      evaluateSlaBreaches(
        ticket({ firstResponseAt: new Date(now.getTime() - 30 * 60_000) }),
        record,
        now,
      ),
    ).toEqual([]);
  });

  it("recomputes deadlines when priority changes but keeps dedupe flags", async () => {
    const services = createMockModuleServices({
      moduleName: "tickets",
      moduleConfig: { read: async () => config },
    });
    const original = ticket();
    const first = await ensureTicketSla(services, original, config);
    expect(first?.priority).toBe("normal");

    const notified: SlaRecord = {
      ...(first as SlaRecord),
      firstResponseNotified: true,
      firstResponseBreachedAt: now.getTime(),
    };
    await services.data
      .guild("guild-1")
      .set(slaKey(original.id), notified);

    const escalated = await ensureTicketSla(
      services,
      { ...original, priority: "urgent" },
      config,
    );
    expect(escalated?.priority).toBe("urgent");
    expect(escalated?.firstResponseNotified).toBe(true);
    expect(escalated?.firstResponseDueAt).toBe(
      new Date(original.createdAt).getTime() + 15 * 60_000,
    );
  });
});

describe("ticket SLA sweep", () => {
  it("posts once per breach type and dedupes later sweeps", async () => {
    const send = vi.fn(async () => undefined);
    const row = ticket();
    const services = createMockModuleServices({
      moduleName: "tickets",
      moduleConfig: { read: async () => config },
      db: {
        tickets: {
          listOpenTicketGuildIds: async () => [{ guildId: "guild-1" }],
          listOpenTickets: async () => [row],
        } as never,
      },
      client: {
        channels: { fetch: async () => ({ send }) } as never,
      },
    });

    const first = await sweepTicketSla(services, now);
    expect(first).toBeGreaterThanOrEqual(1);
    expect(send).toHaveBeenCalledTimes(1);

    const second = await sweepTicketSla(services, now);
    expect(second).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
