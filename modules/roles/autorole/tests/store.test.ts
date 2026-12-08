import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { processPendingAutoroles } from "../store.js";

interface PendingRow {
  id: string;
  guildId: string;
  userId: string;
  roleIds: string[];
  assignAt: Date;
  nextAttemptAt: Date;
  attempts: number;
}

function createAutoroleHelper(rows: PendingRow[]) {
  return {
    findByUser: async (guildId: string, userId: string) =>
      rows.find((row) => row.guildId === guildId && row.userId === userId) ??
      null,
    upsertPending: async (input: {
      guildId: string;
      userId: string;
      roleIds: string[];
      assignAt: Date;
      nextAttemptAt: Date;
    }) => {
      const existing = rows.find(
        (row) => row.guildId === input.guildId && row.userId === input.userId,
      );
      if (existing) {
        existing.roleIds = input.roleIds;
        existing.assignAt = input.assignAt;
        existing.nextAttemptAt = input.nextAttemptAt;
        existing.attempts = 0;
        return existing;
      }
      const row: PendingRow = {
        id: `pending-${rows.length + 1}`,
        guildId: input.guildId,
        userId: input.userId,
        roleIds: input.roleIds,
        assignAt: input.assignAt,
        nextAttemptAt: input.nextAttemptAt,
        attempts: 0,
      };
      rows.push(row);
      return row;
    },
    listDue: async (
      nowMs: number,
      limit: number,
      filters: { guildId?: string; userId?: string } = {},
    ) =>
      rows
        .filter((row) => row.nextAttemptAt.getTime() <= nowMs)
        .filter((row) => !filters.guildId || row.guildId === filters.guildId)
        .filter((row) => !filters.userId || row.userId === filters.userId)
        .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
        .slice(0, limit),
    recordAttempt: async (
      id: string,
      input: { attempts: number; nextAttemptAt: Date },
    ) => {
      const row = rows.find((entry) => entry.id === id);
      if (!row) return null;
      row.attempts = input.attempts;
      row.nextAttemptAt = input.nextAttemptAt;
      return row;
    },
    defer: async (id: string, nextAttemptAt: Date) => {
      const row = rows.find((entry) => entry.id === id);
      if (row) row.nextAttemptAt = nextAttemptAt;
      return row ?? null;
    },
    deletePending: async (id: string) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index >= 0) rows.splice(index, 1);
    },
    count: async (guildId: string) =>
      rows.filter((row) => row.guildId === guildId).length,
    cancel: async (guildId: string, userId?: string) => {
      const before = rows.length;
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (!row || row.guildId !== guildId) continue;
        if (userId && row.userId !== userId) continue;
        rows.splice(index, 1);
      }
      return before - rows.length;
    },
    release: async (guildId: string, now: Date) => {
      for (const row of rows) {
        if (row.guildId === guildId) row.nextAttemptAt = now;
      }
    },
  };
}

function createGuild(userId: string, addFails: boolean) {
  const role = { id: "role-a", position: 1, managed: false };
  const member = {
    id: userId,
    user: { bot: false, createdTimestamp: 1 },
    roles: {
      cache: new Map<string, unknown>(),
      add: vi.fn(async () => {
        if (addFails) throw new Error("Missing Permissions");
        member.roles.cache.set("role-a", role);
      }),
      remove: vi.fn(async () => {}),
    },
  };
  const guild = {
    id: "guild-1",
    ownerId: "owner-1",
    roles: { cache: new Map([["role-a", role]]) },
    members: {
      me: { id: "bot-1", roles: { highest: { position: 10 } } },
      cache: new Map([[userId, member]]),
      fetch: vi.fn(async () => member),
    },
  };
  return { guild, member };
}

function createServices(
  rows: PendingRow[],
  guild: unknown,
  logger: { warn: (message: string, meta?: unknown) => void },
  overrides: { isEnabled?: boolean } = {},
) {
  return createMockModuleServices({
    moduleName: "autorole",
    db: {
      roles: { autorole: createAutoroleHelper(rows) } as never,
    },
    client: {
      guilds: {
        cache: new Map([["guild-1", guild]]),
        fetch: async () => guild,
      },
    } as never,
    modules: { isEnabled: () => overrides.isEnabled ?? true },
    observability: { logger: { warn: logger.warn } },
  });
}

function dueRow(userId: string): PendingRow {
  const now = new Date(0);
  return {
    id: `pending-${userId}`,
    guildId: "guild-1",
    userId,
    roleIds: ["role-a"],
    assignAt: now,
    nextAttemptAt: now,
    attempts: 0,
  };
}

describe("autorole pending queue", () => {
  it("drops a permanently failing row after five attempts", async () => {
    const rows = [dueRow("user-fail")];
    const { guild } = createGuild("user-fail", true);
    const logger = { warn: vi.fn<(message: string, meta?: unknown) => void>() };
    const services = createServices(rows, guild, logger);

    let nowMs = 0;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await processPendingAutoroles(services, { nowMs });
      const row = rows[0];
      if (!row) break;
      nowMs = row.nextAttemptAt.getTime();
    }

    expect(rows).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      "[autorole] dropped a pending assignment after repeated failures",
      expect.objectContaining({ attempts: 5 }),
    );
  });

  it("keeps a healthy row from being blocked by a failing head", async () => {
    const rows = [dueRow("user-fail"), dueRow("user-ok")];
    const failing = createGuild("user-fail", true);
    const healthy = createGuild("user-ok", false);
    const guild = {
      ...healthy.guild,
      members: {
        ...healthy.guild.members,
        cache: new Map([
          ["user-fail", failing.member],
          ["user-ok", healthy.member],
        ]),
        fetch: vi.fn(async (userId: string) =>
          userId === "user-fail" ? failing.member : healthy.member,
        ),
      },
    };
    const logger = { warn: vi.fn<(message: string, meta?: unknown) => void>() };
    const services = createServices(rows, guild, logger);

    const result = await processPendingAutoroles(services, { nowMs: 0 });

    expect(result).toEqual({ processed: 1, failed: 1 });
    expect(rows.map((row) => row.userId)).toEqual(["user-fail"]);
    expect(rows[0]?.attempts).toBe(1);
    expect(rows[0]?.nextAttemptAt.getTime()).toBe(60_000);
  });

  it("drops queued rows for a disabled module", async () => {
    const rows = [dueRow("user-ok")];
    const { guild } = createGuild("user-ok", false);
    const services = createServices(rows, guild, { warn: vi.fn<(message: string, meta?: unknown) => void>() }, {
      isEnabled: false,
    });

    await processPendingAutoroles(services, { nowMs: 0 });

    expect(rows).toHaveLength(0);
  });

  it("parks a paused queue without counting an attempt", async () => {
    const rows = [dueRow("user-ok")];
    const { guild } = createGuild("user-ok", false);
    const services = createServices(rows, guild, {
      warn: vi.fn<(message: string, meta?: unknown) => void>(),
    });
    await services.moduleConfig.save("guild-1", "autorole", "autorole", {
      paused: true,
    });

    await processPendingAutoroles(services, { nowMs: 0 });

    expect(rows[0]?.attempts).toBe(0);
    expect(rows[0]?.nextAttemptAt.getTime()).toBe(3_600_000);
  });
});
