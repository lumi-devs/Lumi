import type { ModuleRpcRoute, ModuleServices } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it } from "vitest";
import { AppealKeyPrefix, type AppealRecord } from "../../modules/moderation/mod/appeals.js";
import { moderationRpcRoutes } from "../../modules/moderation/mod/rpc.js";
import {
  AdminId,
  callRoute,
  fakeClient,
  fakeGuild,
  fakeMember,
  findRoute,
  GuildId,
  MemberId,
  OtherGuildId,
  StaffId,
} from "./fixtures/rpc.js";

interface FakeCase {
  id: string;
  guildId: string;
  caseNumber: number;
  type: string;
  targetId: string;
  moderatorId: string;
  reason: string | null;
  messageId: string | null;
  channelId: string | null;
  active: boolean;
  duration: number | null;
  expiresAt: Date | null;
  metadata: unknown;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeFilters {
  targetId?: string;
  moderatorId?: string;
  type?: string;
  active?: boolean;
  archived?: "exclude" | "include" | "only";
  createdAfter?: Date;
  createdBefore?: Date;
}

const CasePath = "/api/v1/guilds/:guildId/moderation/cases";
const AppealDecisionPath =
  "/api/v1/guilds/:guildId/moderation/appeals/:caseNumber/decision";
const Now = new Date("2026-01-02T03:04:05.000Z");

function isArchived(row: FakeCase): boolean {
  return (
    typeof row.metadata === "object" &&
    row.metadata !== null &&
    (row.metadata as { archived?: unknown }).archived === true
  );
}

function matches(row: FakeCase, filters: FakeFilters): boolean {
  if (filters.targetId && row.targetId !== filters.targetId) return false;
  if (filters.moderatorId && row.moderatorId !== filters.moderatorId) {
    return false;
  }
  if (filters.type && row.type !== filters.type.toUpperCase()) return false;
  if (filters.active !== undefined && row.active !== filters.active) return false;
  if (filters.archived === "exclude" && isArchived(row)) return false;
  if (filters.archived === "only" && !isArchived(row)) return false;
  if (filters.createdAfter && row.createdAt < filters.createdAfter) return false;
  if (filters.createdBefore && row.createdAt > filters.createdBefore) {
    return false;
  }
  return true;
}

function fakeModeration(rows: FakeCase[]) {
  return {
    async findByNumber(guildId: string, caseNumber: number) {
      return (
        rows.find(
          (row) => row.guildId === guildId && row.caseNumber === caseNumber,
        ) ?? null
      );
    },
    async amend(
      guildId: string,
      caseNumber: number,
      patch: { metadata?: unknown },
    ) {
      const row = rows.find(
        (entry) =>
          entry.guildId === guildId && entry.caseNumber === caseNumber,
      );
      if (!row) return null;
      if (patch.metadata !== undefined) row.metadata = patch.metadata;
      row.updatedAt = Now;
      return row;
    },
    async listForGuild(
      guildId: string,
      filters: FakeFilters,
      options: {
        cursor?: number;
        direction?: "older" | "newer";
        limit?: number;
      },
    ) {
      const limit = Math.min(50, Math.max(1, options.limit ?? 20));
      const direction = options.direction === "newer" ? "newer" : "older";
      let matching = rows
        .filter((row) => row.guildId === guildId && matches(row, filters))
        .sort((left, right) => left.caseNumber - right.caseNumber);
      if (options.cursor !== undefined) {
        matching =
          direction === "newer"
            ? matching.filter((row) => row.caseNumber > options.cursor!)
            : matching.filter((row) => row.caseNumber < options.cursor!);
      }
      const page = matching.slice(0, limit);
      const hasMore = matching.length > limit;
      const nextCursor = page.at(-1)?.caseNumber ?? null;
      return {
        rows: direction === "newer" ? [...page].reverse() : [...page].reverse(),
        hasMore,
        nextCursor,
      };
    },
    async countForGuild(guildId: string, filters: FakeFilters) {
      return rows.filter(
        (row) => row.guildId === guildId && matches(row, filters),
      ).length;
    },
  };
}

function seedCases(): FakeCase[] {
  return [
    {
      id: "case-a-1",
      guildId: GuildId,
      caseNumber: 1,
      type: "BAN",
      targetId: MemberId,
      moderatorId: StaffId,
      reason: "raid",
      messageId: "723456789012345678",
      channelId: "823456789012345678",
      active: true,
      duration: null,
      expiresAt: null,
      metadata: {},
      createdAt: Now,
      updatedAt: Now,
    },
    {
      id: "case-a-2",
      guildId: GuildId,
      caseNumber: 2,
      type: "WARN",
      targetId: AdminId,
      moderatorId: StaffId,
      reason: "spam",
      messageId: null,
      channelId: null,
      active: true,
      duration: null,
      expiresAt: null,
      metadata: { archived: true },
      createdAt: Now,
      updatedAt: Now,
    },
  ];
}

function servicesFor(
  rows: FakeCase[],
  allowedNodes: readonly string[],
): ModuleServices {
  const guild = fakeGuild({
    members: [
      fakeMember(StaffId, { roleIds: ["623456789012345678"] }),
      fakeMember(AdminId),
    ],
  });
  const otherGuild = fakeGuild({
    id: OtherGuildId,
    members: [fakeMember(AdminId)],
  });
  const services = createMockModuleServices({
    client: fakeClient([guild, otherGuild]),
    permits: {
      explainPermit: async (input: { permitNode: string }) => ({
        allowed: allowedNodes.includes(input.permitNode),
      }),
      hasWhitelistScope: async () => false,
    } as never,
    db: { moderation: fakeModeration(rows) } as never,
  });
  (services.client as unknown as { channels: unknown }).channels = {
    fetch: async () => null,
  };
  return services;
}

function route(path: string, method: string): ModuleRpcRoute<ModuleServices> {
  return findRoute(moderationRpcRoutes, path, method);
}

describe("moderation RPC authorization", () => {
  it("lets a moderator read cases but not decide appeals", async () => {
    const services = servicesFor(seedCases(), ["mod.case"]);

    const list = await callRoute(route(CasePath, "GET"), services, {
      method: "GET",
      query: { actorId: StaffId },
    });
    expect(list.status).toBe(200);
    expect((list.body as { rows: unknown[] }).rows).toHaveLength(1);

    const decision = await callRoute(
      route(AppealDecisionPath, "POST"),
      services,
      { params: { caseNumber: "1" }, body: { actorId: StaffId } },
    );
    expect(decision.status).toBe(403);
  });

  it("returns 404 for a case in another guild", async () => {
    const services = servicesFor(seedCases(), ["admin.*"]);
    const response = await callRoute(
      route(`${CasePath}/:caseNumber`, "GET"),
      services,
      {
        guildId: OtherGuildId,
        method: "GET",
        params: { caseNumber: "1" },
        query: { actorId: AdminId },
      },
    );
    expect(response.status).toBe(404);
  });

  it("requires membership", async () => {
    const services = servicesFor(seedCases(), ["admin.*"]);
    const response = await callRoute(route(CasePath, "GET"), services, {
      method: "GET",
      query: { actorId: "999999999999999999" },
    });
    expect(response.status).toBe(403);
  });
});

describe("moderation RPC filters and archive state", () => {
  it("passes filters through and hides archived cases by default", async () => {
    const services = servicesFor(seedCases(), ["mod.case"]);
    const bans = await callRoute(route(CasePath, "GET"), services, {
      method: "GET",
      query: { actorId: StaffId, type: "ban" },
    });
    expect(bans.status).toBe(200);
    expect(
      (bans.body as { rows: Array<{ caseNumber: number }> }).rows.map(
        (row) => row.caseNumber,
      ),
    ).toEqual([1]);

    const archived = await callRoute(route(CasePath, "GET"), services, {
      method: "GET",
      query: { actorId: StaffId, archived: "only" },
    });
    expect(
      (archived.body as { rows: Array<{ caseNumber: number }> }).rows.map(
        (row) => row.caseNumber,
      ),
    ).toEqual([2]);
  });

  it("toggles archive state idempotently and reports it in the detail", async () => {
    const rows = seedCases();
    const services = servicesFor(rows, ["mod.case"]);

    const first = await callRoute(
      route(`${CasePath}/:caseNumber/archive`, "POST"),
      services,
      { params: { caseNumber: "1" }, body: { actorId: StaffId } },
    );
    expect(first.body).toEqual({ archived: true, changed: true });

    const second = await callRoute(
      route(`${CasePath}/:caseNumber/archive`, "POST"),
      services,
      { params: { caseNumber: "1" }, body: { actorId: StaffId } },
    );
    expect(second.body).toEqual({ archived: true, changed: false });

    const detail = await callRoute(
      route(`${CasePath}/:caseNumber`, "GET"),
      services,
      {
        method: "GET",
        params: { caseNumber: "1" },
        query: { actorId: StaffId },
      },
    );
    expect(detail.status).toBe(200);
    expect(
      (detail.body as { case: { archived: boolean } }).case.archived,
    ).toBe(true);

    const unarchive = await callRoute(
      route(`${CasePath}/:caseNumber/unarchive`, "POST"),
      services,
      { params: { caseNumber: "1" }, body: { actorId: StaffId } },
    );
    expect(unarchive.body).toEqual({ archived: false, changed: true });
  });
});

describe("moderation appeal decisions", () => {
  async function seedAppeal(services: ModuleServices): Promise<AppealRecord> {
    const record: AppealRecord = {
      caseId: "case-a-1",
      caseNumber: 1,
      userId: MemberId,
      threadId: "923456789012345678",
      reason: "Please review",
      status: "open",
      createdAt: Now.toISOString(),
    };
    await services.data
      .guild(GuildId)
      .set(`${AppealKeyPrefix}${record.caseId}`, record);
    return record;
  }

  it("decides once and returns the stored outcome on a repeat", async () => {
    const services = servicesFor(seedCases(), ["admin.*"]);
    await seedAppeal(services);

    const first = await callRoute(route(AppealDecisionPath, "POST"), services, {
      params: { caseNumber: "1" },
      body: { actorId: AdminId, decision: "uphold", reason: "Evidence holds" },
    });
    expect(first.status).toBe(200);
    expect(
      (first.body as { alreadyDecided: boolean }).alreadyDecided,
    ).toBe(false);

    const second = await callRoute(route(AppealDecisionPath, "POST"), services, {
      params: { caseNumber: "1" },
      body: { actorId: AdminId, decision: "revoke", reason: "Second click" },
    });
    expect(second.status).toBe(200);
    expect(
      (second.body as { alreadyDecided: boolean }).alreadyDecided,
    ).toBe(true);
    expect(
      (second.body as { record: { status: string } }).record.status,
    ).toBe("upheld");
  });
});
