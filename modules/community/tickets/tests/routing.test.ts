import { createMockModuleServices } from "@lumi/module-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleTicketInteraction, TicketRouteHandlers } from "../interactions.ts";
import {
  parseTicketId,
  type TicketIdName,
  TicketIdSpecs,
  TicketIds,
} from "../routing.ts";

/** Sample arguments for every emitter, used to build and round-trip each id. */
const Samples: Record<TicketIdName, string[]> = {
  panelSelect: ["panel-1"],
  panelOpen: ["panel-1", "category-1"],
  modalOpen: ["panel-1", "category-1"],
  openMenu: ["token-1", "0"],
  openSkip: ["token-1", "1"],
  openModal: ["token-1"],
  closeConfirm: ["ticket-1"],
  closeCancel: ["ticket-1"],
  feedback: ["ticket-1", "5"],
  prioritySet: ["ticket-1"],
};

const Builders: Record<TicketIdName, () => string> = {
  panelSelect: () => TicketIds.panelSelect("panel-1"),
  panelOpen: () => TicketIds.panelOpen("panel-1", "category-1"),
  modalOpen: () => TicketIds.modalOpen("panel-1", "category-1"),
  openMenu: () => TicketIds.openMenu("token-1", 0),
  openSkip: () => TicketIds.openSkip("token-1", 1),
  openModal: () => TicketIds.openModal("token-1"),
  closeConfirm: () => TicketIds.closeConfirm("ticket-1"),
  closeCancel: () => TicketIds.closeCancel("ticket-1"),
  feedback: () => TicketIds.feedback("ticket-1", 5),
  prioritySet: () => TicketIds.prioritySet("ticket-1"),
};

const names = Object.keys(TicketIdSpecs) as TicketIdName[];

const routeOf = (name: TicketIdName): string => {
  const spec = TicketIdSpecs[name];
  return `${spec.kind}:${spec.action}`;
};

type Kind = "button" | "select" | "modal";

function fakeInteraction(
  kind: Kind,
  customId: string,
  extra: Record<string, unknown> = {},
) {
  const replies: unknown[] = [];
  return {
    replies,
    guildId: "guild-1",
    channelId: "channel-1",
    customId,
    user: { id: "user-1", username: "user", displayName: "User", tag: "user#1" },
    member: null,
    guild: null,
    values: [] as string[],
    deferred: false,
    replied: false,
    isRepliable: () => true,
    isModalSubmit: () => kind === "modal",
    isButton: () => kind === "button",
    isAnySelectMenu: () => kind === "select",
    reply: async (payload: unknown) => {
      replies.push(payload);
      return undefined;
    },
    editReply: async (payload: unknown) => {
      replies.push(payload);
      return undefined;
    },
    deferUpdate: async () => undefined,
    ...extra,
  };
}

function servicesWith(tickets: Record<string, unknown>) {
  return createMockModuleServices({
    db: {
      tickets: tickets as never,
    },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ticket customId routing", () => {
  it("has exactly one handler per emitted route", () => {
    const emitted = [...new Set(names.map(routeOf))].sort();
    expect(Object.keys(TicketRouteHandlers).sort()).toEqual(emitted);
  });

  it("round-trips every id the module can emit", () => {
    for (const name of names) {
      const customId = Builders[name]();
      expect(customId.startsWith("tickets:")).toBe(true);
      const parsed = parseTicketId(customId);
      expect(parsed, customId).not.toBeNull();
      expect(parsed?.name).toBe(name);
      expect(parsed?.route).toBe(routeOf(name));
      expect([...(parsed?.args ?? [])]).toEqual(Samples[name]);
      expect(TicketRouteHandlers[parsed!.route]).toBeDefined();
    }
  });

  it("rejects foreign, unknown, truncated, and extra-segment ids", () => {
    expect(parseTicketId("rolemenu:panel:select:1")).toBeNull();
    expect(parseTicketId("tickets:panel")).toBeNull();
    expect(parseTicketId("tickets:panel:unknown:1")).toBeNull();
    expect(parseTicketId("tickets:panel:select")).toBeNull();
    expect(parseTicketId("tickets:panel:select:1:2")).toBeNull();
    expect(parseTicketId("tickets:panel:select::")).toBeNull();
  });

  it("dispatches a panel select on the panel id, not the action position", async () => {
    const findPanel = vi.fn(async () => null);
    const findCategory = vi.fn(async () => null);
    const services = servicesWith({ findPanel, findCategory });
    const interaction = fakeInteraction(
      "select",
      TicketIds.panelSelect("panel-xyz"),
      { values: ["category-1"] },
    );

    await handleTicketInteraction(interaction as never, services);

    expect(findPanel).toHaveBeenCalledWith("panel-xyz");
    expect(findCategory).toHaveBeenCalledWith(
      "guild-1",
      "category-1",
    );
    expect(interaction.replies).toHaveLength(1);
  });

  it("dispatches the Open Ticket button with the encoded default category", async () => {
    const findPanel = vi.fn(async () => null);
    const findCategory = vi.fn(async () => null);
    const services = servicesWith({ findPanel, findCategory });
    const interaction = fakeInteraction(
      "button",
      TicketIds.panelOpen("panel-xyz", "category-abc"),
    );

    await handleTicketInteraction(interaction as never, services);

    expect(findPanel).toHaveBeenCalledWith("panel-xyz");
    expect(findCategory).toHaveBeenCalledWith("guild-1", "category-abc");
  });

  it("dispatches feedback with the ticket id and rating segments", async () => {
    const findTicketById = vi.fn(async () => null);
    const services = servicesWith({ findTicketById });
    const interaction = fakeInteraction(
      "button",
      TicketIds.feedback("ticket-42", 3),
    );

    await handleTicketInteraction(interaction as never, services);

    expect(findTicketById).toHaveBeenCalledWith("ticket-42");
  });

  it("dispatches a session menu select with the token segment", async () => {
    const services = servicesWith({ findCategory: vi.fn(async () => null) });
    const get = vi.spyOn(services.db.cache, "get");
    const interaction = fakeInteraction(
      "select",
      TicketIds.openMenu("token-7", 2),
      { values: ["0"] },
    );

    await handleTicketInteraction(interaction as never, services);

    expect(get).toHaveBeenCalledWith("tickets:open-session:token-7");
  });

  it("ignores an id whose interaction kind does not match the handler", async () => {
    const findPanel = vi.fn(async () => null);
    const services = servicesWith({ findPanel });
    const interaction = fakeInteraction(
      "button",
      TicketIds.panelSelect("panel-xyz"),
    );

    await handleTicketInteraction(interaction as never, services);

    expect(findPanel).not.toHaveBeenCalled();
    expect(interaction.replies).toHaveLength(0);
  });
});
