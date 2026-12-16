import { createMockModuleServices } from "@lumi/module-kit/testing";
import { type Message, PermissionFlagsBits, type Role } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import mainRolesModule, { setMainRoleIds } from "../index.ts";

const onRoleUpdate = mainRolesModule.listeners.find(
  (l) => l.event === "roleUpdate",
)!;
const onMessageCreate = mainRolesModule.listeners.find(
  (l) => l.event === "messageCreate",
)!;

describe("main roles protection", () => {
  it("strips dangerous permissions added to a protected Main Role", async () => {
    const services = createMockModuleServices();
    await setMainRoleIds(services, "guild-1", ["role-1"]);

    const setPermissions = vi.fn(async () => ({}));
    const oldRole = {
      id: "role-1",
      guild: { id: "guild-1" },
      permissions: { bitfield: PermissionFlagsBits.SendMessages },
    } as unknown as Role;
    const newRole = {
      id: "role-1",
      guild: { id: "guild-1" },
      permissions: {
        bitfield:
          PermissionFlagsBits.SendMessages | PermissionFlagsBits.Administrator,
      },
      setPermissions,
    } as unknown as Role;

    await (
      onRoleUpdate.handler as (
        o: Role,
        n: Role,
        s: typeof services,
      ) => Promise<void>
    )(oldRole, newRole, services);

    expect(setPermissions).toHaveBeenCalledWith(
      PermissionFlagsBits.SendMessages,
      expect.stringContaining("Main Roles"),
    );
  });

  it("deletes messages from untrusted members mentioning a protected Main Role", async () => {
    const services = createMockModuleServices({
      permits: {
        explainPermit: async () => ({ allowed: false, rows: [] }),
      } as never,
    });
    await setMainRoleIds(services, "guild-1", ["role-1"]);

    const del = vi.fn(async () => ({}));
    const message = {
      guild: { id: "guild-1", ownerId: "owner-1" },
      channelId: "chan-1",
      author: { id: "user-2", bot: false },
      member: {
        id: "user-2",
        roles: { cache: new Map() },
        permissions: { has: () => false },
      },
      mentions: {
        roles: new Map([["role-1", { id: "role-1" }]]),
      },
      delete: del,
    } as unknown as Message;

    await (
      onMessageCreate.handler as (m: Message, s: typeof services) => Promise<void>
    )(message, services);

    expect(del).toHaveBeenCalledTimes(1);
  });
});
