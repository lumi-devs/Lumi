import type { ModuleServices } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { ChatInputCommandInteraction, Message } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import afkModule from "../index.js";

function createAfkServices(
  overrides: {
    readonly existing?: { userId: string; reason: string; createdAt: Date } | null;
    readonly entries?: Array<{ userId: string; reason: string; createdAt: Date }>;
    readonly isRemovalCooldown?: boolean;
    readonly deleteError?: Error;
    readonly config?: unknown;
  } = {},
) {
  const setRemovalCooldown = vi.fn(async () => undefined);
  const findEntry = vi.fn(async () => overrides.existing ?? null);
  const upsertEntry = vi.fn(async () => undefined);
  const listEntries = vi.fn(async () => overrides.entries ?? []);
  const isRemovalCooldown = vi.fn(
    async () => overrides.isRemovalCooldown ?? false,
  );
  const deleteEntry = vi.fn(async () => {
    if (overrides.deleteError) throw overrides.deleteError;
  });

  const services = createMockModuleServices({
    moduleName: "afk",
    moduleConfig: {
      read: vi.fn(async () => overrides.config ?? null),
    },
    config: {
      get: vi.fn(async () => ","),
    } as never,
    db: {
      utility: {
        afk: {
          setRemovalCooldown,
          findEntry,
          upsertEntry,
          listEntries,
          isRemovalCooldown,
          deleteEntry,
          deleteByUser: vi.fn(async () => ({ count: 0 })),
        },
      },
    } as unknown as ModuleServices["db"],
  });

  return {
    services,
    mocks: {
      setRemovalCooldown,
      findEntry,
      upsertEntry,
      listEntries,
      isRemovalCooldown,
      deleteEntry,
    },
  };
}

describe("afk module", () => {
  const afkCommand = afkModule.commands?.[0];
  const onMessage = afkModule.listeners?.[0];

  it("sets AFK via slash command without setting removal cooldown", async () => {
    const { services, mocks } = createAfkServices();
    const reply = vi.fn(async () => undefined);
    const setNickname = vi.fn(async () => undefined);
    const interaction = {
      guildId: "123456789012345678",
      user: { id: "223456789012345678" },
      member: {
        displayName: "Alice",
        manageable: true,
        setNickname,
      },
      options: {
        getString: () => "Sleeping",
      },
      reply,
    } as unknown as ChatInputCommandInteraction;

    await afkCommand?.execute(interaction, services);

    expect(mocks.setRemovalCooldown).not.toHaveBeenCalled();
    expect(mocks.upsertEntry).toHaveBeenCalledWith(
      "123456789012345678",
      "223456789012345678",
      "Sleeping",
    );
    expect(reply).toHaveBeenCalledTimes(1);
    expect(setNickname).toHaveBeenCalledWith("[AFK] Alice", "AFK");
  });

  it("sets removal cooldown when invoked via prefix command", async () => {
    const { services, mocks } = createAfkServices();
    const reply = vi.fn(async () => undefined);
    const interaction = {
      guildId: "123456789012345678",
      user: { id: "223456789012345678" },
      member: null,
      sourceMessage: { id: "msg-1" },
      options: {
        getString: () => null,
      },
      reply,
    } as unknown as ChatInputCommandInteraction;

    await afkCommand?.execute(interaction, services);

    expect(mocks.setRemovalCooldown).toHaveBeenCalledWith(
      "123456789012345678",
      "223456789012345678",
      2000,
    );
    expect(mocks.upsertEntry).toHaveBeenCalledWith(
      "123456789012345678",
      "223456789012345678",
      "AFK",
    );
  });

  it("caches afk config in services.db.cache under afk: prefix", async () => {
    const { services } = createAfkServices({
      config: { nickPrefixEnabled: false, nickPrefix: "[Away] " },
    });
    const reply = vi.fn(async () => undefined);
    const interaction = {
      guildId: "123456789012345678",
      user: { id: "223456789012345678" },
      member: null,
      options: { getString: () => "Busy" },
      reply,
    } as unknown as ChatInputCommandInteraction;

    await afkCommand?.execute(interaction, services);
    await afkCommand?.execute(interaction, services);

    expect(services.moduleConfig.read).toHaveBeenCalledTimes(1);
    const cached = await services.db.cache.get("afk:config:123456789012345678");
    expect(cached).toMatchObject({ nickPrefixEnabled: false, nickPrefix: "[Away] " });
  });

  it("returns early when deleteEntry fails on messageCreate", async () => {
    const { services, mocks } = createAfkServices({
      entries: [
        {
          userId: "223456789012345678",
          reason: "AFK",
          createdAt: new Date(Date.now() - 10_000),
        },
      ],
      deleteError: new Error("db down"),
    });
    const reply = vi.fn(async () => undefined);
    const setNickname = vi.fn(async () => undefined);
    const message = {
      inGuild: () => true,
      guildId: "123456789012345678",
      content: "hello",
      author: { id: "223456789012345678", bot: false },
      member: {
        displayName: "[AFK] Alice",
        manageable: true,
        setNickname,
      },
      mentions: { users: new Map() },
      client: { user: { id: "999999999999999999" } },
      reply,
    } as unknown as Message;

    await onMessage?.handler(message as never, services as never);

    expect(mocks.deleteEntry).toHaveBeenCalledTimes(1);
    expect(setNickname).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it("ignores mention-prefixed afk commands and replies when mentioning an AFK user", async () => {
    const { services, mocks } = createAfkServices({
      entries: [
        {
          userId: "323456789012345678",
          reason: "Lunch",
          createdAt: new Date(Date.now() - 60_000),
        },
      ],
    });
    const reply = vi.fn(async () => undefined);

    const mentionAfkCmd = {
      inGuild: () => true,
      guildId: "123456789012345678",
      content: "<@!999999999999999999> afk brb",
      author: { id: "223456789012345678", bot: false },
      mentions: { users: new Map() },
      client: { user: { id: "999999999999999999" } },
      reply,
    } as unknown as Message;

    await onMessage?.handler(mentionAfkCmd as never, services as never);
    expect(mocks.listEntries).not.toHaveBeenCalled();

    const normalMsg = {
      inGuild: () => true,
      guildId: "123456789012345678",
      content: "hey <@323456789012345678>",
      author: { id: "223456789012345678", bot: false },
      mentions: {
        users: new Map([
          [
            "323456789012345678",
            { id: "323456789012345678", bot: false, displayName: "Bob", username: "bob" },
          ],
        ]),
      },
      guild: { members: { cache: new Map() } },
      client: { user: { id: "999999999999999999" } },
      reply,
    } as unknown as Message;

    await onMessage?.handler(normalMsg as never, services as never);
    expect(reply).toHaveBeenCalledTimes(1);
  });
});
