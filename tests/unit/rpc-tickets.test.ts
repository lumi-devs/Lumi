import { beforeEach, describe, expect, it, vi } from "vitest";
import { ticketRpcRoutes } from "../../modules/community/tickets/rpc.ts";
import {
  AdminId,
  callRoute,
  fakeGuild,
  fakeMember,
  findRoute,
  GuildId,
  MemberId,
  OtherGuildId,
  rpcServices,
  StaffId,
  StaffRoleId,
} from "./fixtures/rpc.js";

const ClosePath = "/api/v1/guilds/:guildId/tickets/:ticketId/close";
const ReopenPath = "/api/v1/guilds/:guildId/tickets/:ticketId/reopen";
const AssignPath = "/api/v1/guilds/:guildId/tickets/:ticketId/assign";
const SlaPath = "/api/v1/guilds/:guildId/tickets/:ticketId/sla";

const TicketId = "ticket-1";
const ChannelId = "723456789012345678";

function ticketRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: TicketId,
    guildId: GuildId,
    categoryId: null,
    category: null,
    channelId: ChannelId,
    userId: MemberId,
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
    lastActivityAt: new Date("2026-12-01T00:00:00.000Z"),
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

interface ServicesOptions {
  ticket?: Record<string, unknown> | null;
  permit?: (node: string) => boolean;
  tickets?: Record<string, unknown>;
}

function services(options: ServicesOptions = {}) {
  const guild = fakeGuild({
    members: [
      fakeMember(AdminId, { permissions: true }),
      fakeMember(StaffId, { roleIds: [StaffRoleId] }),
      fakeMember(MemberId),
    ],
  });
  const base = rpcServices({
    guilds: [guild],
    permit: options.permit ?? (() => true),
    moduleConfig: {
      read: async (_guildId: string, key: string) =>
        key === "tickets" ? { staffRoleIds: [StaffRoleId] } : undefined,
      save: async () => undefined,
    },
  });
  const ticket =
    options.ticket === undefined ? ticketRecord() : options.ticket;
  return {
    ...base,
    db: {
      ...base.db,
      tickets: {
        ...base.db.tickets,
        findTicketById: async () => ticket,
        updateTicket: vi.fn(async () => ticket),
        claimTicketAsAdmin: vi.fn(async () => ({ count: 1 })),
        releaseTicketIfClaimed: vi.fn(async () => ({ count: 1 })),
        releaseTicketIfClaimedBy: vi.fn(async () => ({ count: 1 })),
        ...options.tickets,
      },
    },
  } as unknown as typeof base;
}

describe("tickets module RPC authorization", () => {
  beforeEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("denies a guild admin who is not ticket staff", async () => {
    const base = services({
      permit: (node) => node === "admin.*",
    });

    const result = await callRoute(
      findRoute(ticketRpcRoutes, ClosePath, "POST"),
      base,
      {
        params: { ticketId: TicketId },
        body: { actorId: AdminId },
      },
    );

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "forbidden" });
  });

  it("denies a member without Manage Server before touching the ticket", async () => {
    const findTicketById = vi.fn(async () => ticketRecord());
    const base = services({
      permit: () => false,
      tickets: { findTicketById },
    });

    const result = await callRoute(
      findRoute(ticketRpcRoutes, ClosePath, "POST"),
      base,
      {
        params: { ticketId: TicketId },
        body: { actorId: MemberId },
      },
    );

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "forbidden" });
    expect(findTicketById).not.toHaveBeenCalled();
  });

  it("hides tickets that belong to another guild", async () => {
    const base = services({
      ticket: ticketRecord({ guildId: OtherGuildId }),
    });

    const result = await callRoute(
      findRoute(ticketRpcRoutes, ReopenPath, "POST"),
      base,
      {
        params: { ticketId: TicketId },
        body: { actorId: AdminId },
      },
    );

    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: "ticket_not_found" });
  });

  it("requires an actor on the SLA read route", async () => {
    const result = await callRoute(
      findRoute(ticketRpcRoutes, SlaPath, "GET"),
      services(),
      { params: { ticketId: TicketId }, query: {} },
    );

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "invalid_actor" });
  });
});

describe("tickets module RPC actions", () => {
  beforeEach(() => {
    delete process.env.OWNER_IDS;
  });

  it("assigns an open ticket to another staff member", async () => {
    const claimTicketAsAdmin = vi.fn(async () => ({ count: 1 }));
    const base = services({ tickets: { claimTicketAsAdmin } });

    const result = await callRoute(
      findRoute(ticketRpcRoutes, AssignPath, "POST"),
      base,
      {
        params: { ticketId: TicketId },
        body: { actorId: AdminId, userId: StaffId },
      },
    );

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ claimedBy: StaffId });
    expect(claimTicketAsAdmin).toHaveBeenCalledWith(
      TicketId,
      StaffId,
      expect.any(Date),
    );
  });

  it("refuses to assign the ticket opener", async () => {
    const base = services();

    const result = await callRoute(
      findRoute(ticketRpcRoutes, AssignPath, "POST"),
      base,
      {
        params: { ticketId: TicketId },
        body: { actorId: AdminId, userId: MemberId },
      },
    );

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "invalid_user" });
  });

  it("reopens a closed ticket for staff", async () => {
    const updateTicket = vi.fn(async () => ticketRecord({ status: "open" }));
    const base = services({
      ticket: ticketRecord({ status: "closed", closedAt: new Date() }),
      tickets: { updateTicket },
      permit: (node) => node === "admin.*",
    });

    const result = await callRoute(
      findRoute(ticketRpcRoutes, ReopenPath, "POST"),
      base,
      {
        params: { ticketId: TicketId },
        body: { actorId: StaffId },
      },
    );

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ticket: { id: TicketId, status: "open" } });
    expect(updateTicket).toHaveBeenCalledWith(
      TicketId,
      expect.objectContaining({ status: "open" }),
    );
  });

  it("rejects reopening a ticket that is already open", async () => {
    const base = services();

    const result = await callRoute(
      findRoute(ticketRpcRoutes, ReopenPath, "POST"),
      base,
      {
        params: { ticketId: TicketId },
        body: { actorId: AdminId },
      },
    );

    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: "ticket_not_closed" });
  });
});
