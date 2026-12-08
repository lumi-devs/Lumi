import { PermissionFlagsBits } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  hasAdminAccess,
  hasPermitAccess,
  roleIdsFrom,
} from "../../packages/permits/src/access.ts";

function deps(allowed: boolean, enforcePermits = false) {
  const explainPermit = vi.fn(async () => ({ allowed, rows: [] }));
  return {
    explainPermit,
    deps: {
      permits: { explainPermit, hasWhitelistScope: vi.fn(async () => false) },
      config: { get: vi.fn(async () => enforcePermits) },
    } as never,
  };
}

const manageGuild = {
  has: (permission: bigint) => permission === PermissionFlagsBits.ManageGuild,
};
const administrator = {
  has: (permission: bigint) => permission === PermissionFlagsBits.Administrator,
};
const noPermissions = { has: () => false };

describe("hasAdminAccess", () => {
  it("allows a manager when permit enforcement is off", async () => {
    const { deps: services, explainPermit } = deps(true);

    await expect(
      hasAdminAccess(
        services,
        { guildId: "guild", userId: "user", roleIds: [] },
        { memberPermissions: manageGuild },
      ),
    ).resolves.toBe(true);
    expect(explainPermit).toHaveBeenCalledWith(
      expect.objectContaining({ managerBypass: true }),
    );
  });

  it("requires a permit when enforcement is enabled", async () => {
    const { deps: services, explainPermit } = deps(false, true);

    await expect(
      hasAdminAccess(
        services,
        { guildId: "guild", userId: "user", roleIds: [] },
        { memberPermissions: manageGuild },
      ),
    ).resolves.toBe(false);
    expect(explainPermit).toHaveBeenCalledWith(
      expect.objectContaining({
        managerBypass: false,
        memberPermissions: manageGuild,
        permitNode: "admin.*",
      }),
    );
  });

  it("allows a member with an admin permit", async () => {
    const { deps: services } = deps(true);

    await expect(
      hasAdminAccess(
        services,
        {
          guildId: "guild",
          userId: "user",
          roleIds: ["role"],
          guildOwnerId: "owner",
        },
        { memberPermissions: noPermissions },
      ),
    ).resolves.toBe(true);
  });
});

describe("hasPermitAccess", () => {
  it("passes the @everyone role out of the chain", async () => {
    const { deps: services, explainPermit } = deps(true);

    await expect(
      hasPermitAccess(
        services,
        {
          guildId: "guild",
          userId: "user",
          roleIds: ["guild", "role"],
          channelId: "channel",
        },
        "mod.ban",
        { memberPermissions: administrator },
      ),
    ).resolves.toBe(true);
    expect(explainPermit).toHaveBeenCalledWith({
      guildId: "guild",
      userId: "user",
      roleIds: ["role"],
      channelId: "channel",
      guildOwnerId: null,
      permitNode: "mod.ban",
      managerBypass: true,
      memberPermissions: administrator,
    });
  });

  it("denies outside a guild", async () => {
    const { deps: services } = deps(true);
    await expect(
      hasPermitAccess(
        services,
        { guildId: null, userId: "user" },
        "mod.ban",
        { memberPermissions: administrator },
      ),
    ).resolves.toBe(false);
  });

  it("falls back to a security whitelist scope", async () => {
    const hasWhitelistScope = vi.fn(async () => true);
    const services = {
      permits: {
        explainPermit: vi.fn(async () => ({ allowed: false, rows: [] })),
        hasWhitelistScope,
      },
      config: { get: vi.fn(async () => true) },
    } as never;

    await expect(
      hasPermitAccess(
        services,
        { guildId: "guild", userId: "user" },
        "security.antinuke.bypass",
        { memberPermissions: noPermissions },
      ),
    ).resolves.toBe(true);
    expect(hasWhitelistScope).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: "guild", userId: "user" }),
      "security.antinuke",
    );
  });

  it("denies and warns when the evaluator throws", async () => {
    const warn = vi.fn();
    const services = {
      permits: {
        explainPermit: vi.fn(async () => {
          throw new Error("boom");
        }),
      },
      config: { get: vi.fn(async () => false) },
      observability: { logger: { warn } },
    } as never;

    await expect(
      hasPermitAccess(
        services,
        { guildId: "guild", userId: "user" },
        "unknown.node",
        { memberPermissions: noPermissions },
      ),
    ).resolves.toBe(false);
    expect(warn).toHaveBeenCalled();
  });
});

describe("roleIdsFrom", () => {
  it("returns role IDs without the guild role", () => {
    const member = {
      roles: {
        cache: new Map([
          ["guild", { id: "guild" }],
          ["role-a", { id: "role-a" }],
          ["role-b", { id: "role-b" }],
        ]),
      },
    };

    expect(roleIdsFrom(member, "guild")).toEqual(["role-a", "role-b"]);
  });

  it("returns role IDs from an API member", () => {
    expect(roleIdsFrom({ roles: ["guild", "role-a"] }, "guild")).toEqual([
      "role-a",
    ]);
  });

  it("returns an empty list when roles are unavailable", () => {
    expect(roleIdsFrom(null, "guild")).toEqual([]);
  });
});
