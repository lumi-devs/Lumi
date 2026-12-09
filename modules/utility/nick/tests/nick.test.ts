import { createMockModuleServices } from "@lumi/module-kit/testing";
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { canChangeNickname } from "../hierarchy.js";
import nickModule from "../index.js";

describe("nick hierarchy", () => {
  it("blocks changing the guild owner nickname", () => {
    expect(
      canChangeNickname({
        actorTopRolePosition: 100,
        targetTopRolePosition: 1,
        actorIsGuildOwner: false,
        targetIsGuildOwner: true,
      }),
    ).toEqual({
      allowed: false,
      reason: "The server owner's nickname cannot be changed.",
    });
  });

  it("allows guild owner to change non-owner nicknames", () => {
    expect(
      canChangeNickname({
        actorTopRolePosition: 0,
        targetTopRolePosition: 50,
        actorIsGuildOwner: true,
        targetIsGuildOwner: false,
      }),
    ).toEqual({ allowed: true });
  });

  it("requires strictly higher role position", () => {
    expect(
      canChangeNickname({
        actorTopRolePosition: 5,
        targetTopRolePosition: 5,
      }),
    ).toEqual({
      allowed: false,
      reason: "You need a role higher than that member's highest role.",
    });
    expect(
      canChangeNickname({
        actorTopRolePosition: 6,
        targetTopRolePosition: 5,
      }),
    ).toEqual({ allowed: true });
  });
});

describe("nick command", () => {
  const nickCommand = nickModule.commands?.[0];

  it("declares guildOnly and ManageNicknames botPermissions", () => {
    expect(nickCommand?.guildOnly).toBe(true);
    expect(nickCommand?.botPermissions).toEqual([
      PermissionFlagsBits.ManageNicknames,
    ]);
  });

  it("falls back to defaults when moduleConfig.read throws", async () => {
    const services = createMockModuleServices({
      moduleName: "nick",
      moduleConfig: {
        read: vi.fn(async () => {
          throw new Error("read failed");
        }),
      },
    });
    const reply = vi.fn<(payload: unknown) => Promise<void>>(
      async () => undefined,
    );
    const interaction = {
      guild: { id: "123456789012345678", ownerId: "999999999999999999" },
      user: { id: "223456789012345678", tag: "alice#0" },
      options: {
        getUser: () => null,
        getString: () => "NewNick",
      },
      reply,
    } as unknown as ChatInputCommandInteraction;

    await nickCommand?.execute(interaction, services);

    expect(reply).toHaveBeenCalledTimes(1);
    const payload = JSON.stringify(reply.mock.calls[0]?.[0]);
    expect(payload).toContain("Self nicknames disabled");
  });

  it("blocks self-nick for guild owner and unmanageable self", async () => {
    const services = createMockModuleServices({
      moduleName: "nick",
      moduleConfig: {
        read: vi.fn(async () => ({ allowSelfNick: true, maxLength: 32 })),
      },
    });

    const ownerReply = vi.fn<(payload: unknown) => Promise<void>>(
      async () => undefined,
    );
    const ownerInteraction = {
      guild: {
        id: "123456789012345678",
        ownerId: "223456789012345678",
        members: {
          fetch: vi.fn(async () => ({
            id: "223456789012345678",
            manageable: false,
            setNickname: vi.fn(),
          })),
        },
      },
      user: { id: "223456789012345678", tag: "owner#0" },
      options: { getUser: () => null, getString: () => "Boss" },
      reply: ownerReply,
    } as unknown as ChatInputCommandInteraction;

    await nickCommand?.execute(ownerInteraction, services);
    expect(JSON.stringify(ownerReply.mock.calls[0]?.[0])).toContain(
      "server owner",
    );

    const unmanageableReply = vi.fn<(payload: unknown) => Promise<void>>(
      async () => undefined,
    );
    const unmanageableInteraction = {
      guild: {
        id: "123456789012345678",
        ownerId: "999999999999999999",
        members: {
          fetch: vi.fn(async () => ({
            id: "223456789012345678",
            manageable: false,
            setNickname: vi.fn(),
          })),
        },
      },
      user: { id: "223456789012345678", tag: "mod#0" },
      options: { getUser: () => null, getString: () => "Mod" },
      reply: unmanageableReply,
    } as unknown as ChatInputCommandInteraction;

    await nickCommand?.execute(unmanageableInteraction, services);
    expect(JSON.stringify(unmanageableReply.mock.calls[0]?.[0])).toContain(
      "highest role is above mine",
    );
  });

  it("changes self nickname when manageable and allowSelfNick is enabled", async () => {
    const services = createMockModuleServices({
      moduleName: "nick",
      moduleConfig: {
        read: vi.fn(async () => ({ allowSelfNick: true, maxLength: 32 })),
      },
    });
    const setNickname = vi.fn(async () => undefined);
    const reply = vi.fn<(payload: unknown) => Promise<void>>(
      async () => undefined,
    );
    const interaction = {
      guild: {
        id: "123456789012345678",
        ownerId: "999999999999999999",
        members: {
          fetch: vi.fn(async () => ({
            id: "223456789012345678",
            manageable: true,
            setNickname,
          })),
        },
      },
      user: { id: "223456789012345678", tag: "alice#0" },
      options: { getUser: () => null, getString: () => "Ali`ce" },
      reply,
    } as unknown as ChatInputCommandInteraction;

    await nickCommand?.execute(interaction, services);

    expect(setNickname).toHaveBeenCalledWith("Ali`ce", "Self nickname change");
    expect(JSON.stringify(reply.mock.calls[0]?.[0])).toContain(
      "Nickname changed",
    );
  });
});
