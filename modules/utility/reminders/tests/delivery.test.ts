import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { cleanupDeliveredReminders } from "../cleanup.js";
import { deliverDueReminders } from "../delivery.js";
import type { ReminderRecord } from "../store.js";

const now = new Date("2026-06-15T12:00:00.000Z");

function reminderRow(overrides: Partial<ReminderRecord> = {}): ReminderRecord {
  return {
    id: "reminder-1",
    guildId: "guild-1",
    userId: "user-1",
    channelId: null,
    message: "hello",
    remindAt: new Date(now.getTime() - 60_000),
    deliveredAt: null,
    status: "pending",
    recurringCron: null,
    claimedAt: null,
    createdAt: new Date(now.getTime() - 3_600_000),
    ...overrides,
  };
}

describe("reminder delivery", () => {
  it("marks an impossible recurrence as failed instead of delivered", async () => {
    const delivered: unknown[][] = [];
    const failed: unknown[][] = [];
    const services = createMockModuleServices({
      moduleName: "reminders",
      db: {
        utility: {
          reminders: {
            findDue: async () => [
              reminderRow({ recurringCron: "0 0 31 2 *" }),
            ],
            claim: async () => ({ count: 1 }),
            reclaimStale: async () => ({ count: 0 }),
            markDelivered: async (...args: unknown[]) => {
              delivered.push(args);
              return { count: 1 };
            },
            markFailed: async (...args: unknown[]) => {
              failed.push(args);
              return { count: 1 };
            },
          },
        } as never,
      },
      client: {
        users: {
          fetch: async () => ({ send: async () => ({}) }),
        },
      } as never,
      modules: { isEnabled: () => true },
      moduleConfig: {
        read: async () => ({ dmFallback: false }),
      },
    });

    const result = await deliverDueReminders(services, now);

    expect(result.delivered).toBe(1);
    expect(failed).toHaveLength(1);
    expect(delivered).toHaveLength(0);
  });

  it("claims with the claim time and requeues recurring rows", async () => {
    const claimArgs: unknown[][] = [];
    const delivered: unknown[][] = [];
    const services = createMockModuleServices({
      moduleName: "reminders",
      db: {
        utility: {
          reminders: {
            findDue: async () => [
              reminderRow({ recurringCron: "0 9 * * *" }),
            ],
            claim: async (...args: unknown[]) => {
              claimArgs.push(args);
              return { count: 1 };
            },
            reclaimStale: async () => ({ count: 0 }),
            markDelivered: async (...args: unknown[]) => {
              delivered.push(args);
              return { count: 1 };
            },
            markFailed: async () => ({ count: 0 }),
          },
        } as never,
      },
      client: {
        users: {
          fetch: async () => ({ send: async () => ({}) }),
        },
      } as never,
      modules: { isEnabled: () => true },
      moduleConfig: {
        read: async () => ({ dmFallback: false }),
      },
    });

    await deliverDueReminders(services, now);

    expect(claimArgs).toEqual([["reminder-1", "pending", now]]);
    expect(delivered[0]?.[2]).toEqual(
      new Date("2026-06-16T09:00:00.000Z"),
    );
  });
});

describe("reminder retention cleanup", () => {
  it("issues one global delete instead of walking cached guilds", async () => {
    const deleteRetention = vi.fn(async (_where: unknown) => ({ count: 2 }));
    const services = createMockModuleServices({
      moduleName: "reminders",
      db: {
        utility: {
          reminders: { deleteRetention },
        } as never,
      },
      client: { guilds: { cache: new Map() } } as never,
    });

    const removed = await cleanupDeliveredReminders(services, now);

    expect(removed).toBe(2);
    expect(deleteRetention).toHaveBeenCalledTimes(1);
    const where = deleteRetention.mock.calls[0]?.[0] as { guildId?: string };
    expect(where.guildId).toBeUndefined();
  });
});
