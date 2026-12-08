import type { ModuleServices } from "@lumi/module-kit";
import { describe, expect, it, vi } from "vitest";
import { canViewStats } from "../../modules/community/stats/commands.ts";
import { isTicketAdmin } from "../../modules/community/tickets/access.ts";
import { rolemenuCommand } from "../../modules/role-menus/menu/commands/definition.ts";
import nickModule from "../../modules/utility/nick/index.ts";
import tempvcModule from "../../modules/utility/tempvc/index.ts";

const managerPermissions = { has: () => true };

function services(enforcePermits: boolean) {
  const explainPermit = vi.fn(async () => ({ allowed: false, rows: [] }));
  const config = { get: vi.fn(async () => enforcePermits) };
  return {
    explainPermit,
    services: {
      config,
      permits: {
        explainPermit,
        hasWhitelistScope: vi.fn(async () => false),
      },
      moduleConfig: { read: vi.fn(async () => ({})) },
      modules: { isEnabled: () => true },
      observability: { logger: { warn: vi.fn() } },
    } as unknown as ModuleServices,
  };
}

function interaction(overrides: Record<string, unknown> = {}) {
  return {
    guildId: "guild",
    guild: {
      id: "guild",
      ownerId: "owner",
      roles: { cache: new Map() },
      members: { me: { id: "bot", permissions: { has: () => true } } },
    },
    channelId: "channel",
    user: { id: "manager" },
    member: {
      id: "manager",
      roles: {
        cache: new Map([
          ["guild", { id: "guild" }],
          ["role", { id: "role" }],
        ]),
      },
    },
    memberPermissions: managerPermissions,
    reply: vi.fn(async () => undefined),
    ...overrides,
  } as never;
}

const nickCommand = nickModule.commands.find(
  (command) => command.data.name === "nick",
)!;
const tempvcCommand = tempvcModule.commands.find(
  (command) => command.data.name === "tempvc",
)!;

describe("previously bypassed permit call sites", () => {
  it("tickets deny a manager when permits are enforced", async () => {
    const { services: deps, explainPermit } = services(true);
    await expect(
      isTicketAdmin(deps, {
        guildId: "guild",
        guildOwnerId: "owner",
        userId: "manager",
        roleIds: ["role"],
        memberPermissions: managerPermissions,
      }),
    ).resolves.toBe(false);
    expect(explainPermit).toHaveBeenCalledWith(
      expect.objectContaining({
        permitNode: "tickets.admin",
        managerBypass: false,
      }),
    );
  });

  it("stats deny a manager when permits are enforced", async () => {
    const { services: deps, explainPermit } = services(true);
    await expect(
      canViewStats(interaction(), deps, { public: false } as never),
    ).resolves.toBe(false);
    expect(explainPermit).toHaveBeenCalledWith(
      expect.objectContaining({
        permitNode: "stats.view",
        managerBypass: false,
      }),
    );
  });

  it("nick denies a manager renaming another member when enforced", async () => {
    const { services: deps, explainPermit } = services(true);
    await nickCommand.execute(
      interaction({
        options: {
          getUser: () => ({ id: "target" }),
          getString: () => "New",
        },
      }),
      deps,
    );
    expect(explainPermit).toHaveBeenCalledWith(
      expect.objectContaining({ permitNode: "mod.nick", managerBypass: false }),
    );
  });

  it("role menus deny a manager autocomplete when permits are enforced", async () => {
    const { services: deps, explainPermit } = services(true);
    const respond = vi.fn(async () => undefined);
    await rolemenuCommand.autocomplete!(
      interaction({
        options: { getFocused: () => ({ name: "group", value: "" }) },
        respond,
      }),
      deps,
    );
    expect(respond).toHaveBeenCalledWith([]);
    expect(explainPermit).toHaveBeenCalledWith(
      expect.objectContaining({
        permitNode: "rolemenu.manage",
        managerBypass: false,
      }),
    );
  });

  it("tempvc denies a manager opening generator admin when enforced", async () => {
    const { services: deps, explainPermit } = services(true);
    await tempvcCommand.execute(
      interaction({
        options: { getSubcommand: () => "admin" },
      }),
      deps,
    );
    expect(explainPermit).toHaveBeenCalledWith(
      expect.objectContaining({
        permitNode: "tempvc.admin",
        managerBypass: false,
      }),
    );
  });

  it("passes the actor role chain without @everyone", async () => {
    const { services: deps, explainPermit } = services(true);
    await isTicketAdmin(deps, {
      guildId: "guild",
      userId: "manager",
      roleIds: ["guild", "role"],
      memberPermissions: managerPermissions,
    });
    expect(explainPermit).toHaveBeenCalledWith(
      expect.objectContaining({ roleIds: ["role"] }),
    );
  });
});
