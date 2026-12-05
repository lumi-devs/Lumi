import {
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { handleInteraction } from "../../src/core/dispatch.ts";
import { CommandRegistry } from "../../src/core/modules.ts";
import { handlePrefixMessage } from "../../src/core/prefix.ts";

function makeDispatchContext(registry: CommandRegistry) {
  const prisma = {
    userBlacklist: { findUnique: async () => null },
    guildBlacklist: { findUnique: async () => null },
  };
  const cache = {
    async getOrLoad<T>(
      _key: string,
      _ttlMs: number,
      loader: () => Promise<T | null | undefined>,
    ): Promise<T | null> {
      return (await loader()) ?? null;
    },
    incr: async () => 1,
    takeLock: async () => async () => undefined,
  };
  return {
    client: {},
    registry,
    moduleLoader: { isActive: () => true },
    services: {
      prisma,
      configService: { get: async () => false },
      permits: { explainPermit: async () => ({ allowed: false, rows: [] }) },
      helpers: { cache },
    } as never,
    logger: { error: vi.fn() },
    errorStore: { record: vi.fn(async () => ({ id: "trace" })) },
    createPermitPanel: vi.fn(),
  };
}

function makeSlashInteraction(opts: { memberPerms: bigint; appPerms: bigint }) {
  return {
    user: { id: "user" },
    guildId: "guild",
    guild: { ownerId: "owner" },
    channelId: "channel",
    member: { roles: { cache: new Map() } },
    memberPermissions: new PermissionsBitField(opts.memberPerms),
    appPermissions: new PermissionsBitField(opts.appPerms),
    client: {},
    commandName: "purge",
    isAutocomplete: () => false,
    isChatInputCommand: () => true,
    isButton: () => false,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    reply: vi.fn(async () => undefined),
  };
}

function makePrefixMessage(opts: { memberPerms: bigint; botPerms: bigint }) {
  const botField = new PermissionsBitField(opts.botPerms);
  const guild = {
    id: "guild",
    ownerId: "owner",
    roles: { cache: new Map() },
    channels: { cache: new Map() },
    members: {
      me: {
        permissions: botField,
        permissionsIn: () => botField,
      },
    },
  };
  return {
    partial: false,
    content: ",purge",
    author: { id: "user", bot: false },
    guild,
    guildId: guild.id,
    member: {
      id: "user",
      permissions: new PermissionsBitField(opts.memberPerms),
    },
    channel: { id: "channel" },
    channelId: "channel",
    client: { user: { id: "bot" }, users: { cache: new Map() } },
    mentions: {
      users: new Map(),
      members: new Map(),
      roles: new Map(),
      channels: new Map(),
    },
    createdTimestamp: Date.now(),
    reply: vi.fn(async () => undefined),
  };
}

describe("declarative botPermissions & userPermissions preconditions", () => {
  it("blocks slash command when userPermissions are missing and names them", async () => {
    const execute = vi.fn(async () => undefined);
    const registry = new CommandRegistry();
    registry.add({
      module: null,
      userPermissions: [PermissionFlagsBits.ManageMessages],
      botPermissions: [PermissionFlagsBits.ManageMessages],
      data: new SlashCommandBuilder().setName("purge").setDescription("Purge"),
      execute,
    });

    const interaction = makeSlashInteraction({
      memberPerms: 0n,
      appPerms: PermissionFlagsBits.ManageMessages,
    });
    await handleInteraction(
      interaction as never,
      makeDispatchContext(registry) as never,
    );

    expect(execute).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain(
      "ManageMessages",
    );
  });

  it("blocks slash command when botPermissions are missing and names them", async () => {
    const execute = vi.fn(async () => undefined);
    const registry = new CommandRegistry();
    registry.add({
      module: null,
      userPermissions: [PermissionFlagsBits.ManageMessages],
      botPermissions: [
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ReadMessageHistory,
      ],
      data: new SlashCommandBuilder().setName("purge").setDescription("Purge"),
      execute,
    });

    const interaction = makeSlashInteraction({
      memberPerms: PermissionFlagsBits.ManageMessages,
      appPerms: PermissionFlagsBits.ManageMessages,
    });
    await handleInteraction(
      interaction as never,
      makeDispatchContext(registry) as never,
    );

    expect(execute).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    const payload = JSON.stringify(interaction.reply.mock.calls[0]);
    expect(payload).toContain("ReadMessageHistory");
    expect(payload).not.toContain("ManageMessages");
  });

  it("executes slash command when both userPermissions and botPermissions are satisfied", async () => {
    const execute = vi.fn(async () => undefined);
    const registry = new CommandRegistry();
    registry.add({
      module: null,
      userPermissions: [PermissionFlagsBits.ManageMessages],
      botPermissions: [PermissionFlagsBits.ManageMessages],
      data: new SlashCommandBuilder().setName("purge").setDescription("Purge"),
      execute,
    });

    const interaction = makeSlashInteraction({
      memberPerms: PermissionFlagsBits.ManageMessages,
      appPerms: PermissionFlagsBits.ManageMessages,
    });
    await handleInteraction(
      interaction as never,
      makeDispatchContext(registry) as never,
    );

    expect(execute).toHaveBeenCalledTimes(1);
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("enforces userPermissions and botPermissions on prefix commands", async () => {
    const execute = vi.fn(async () => undefined);
    const registry = new CommandRegistry();
    registry.add({
      module: null,
      userPermissions: [PermissionFlagsBits.BanMembers],
      botPermissions: [PermissionFlagsBits.BanMembers],
      data: new SlashCommandBuilder().setName("purge").setDescription("Purge"),
      execute,
    });

    const missingUserMsg = makePrefixMessage({
      memberPerms: 0n,
      botPerms: PermissionFlagsBits.BanMembers,
    });
    await handlePrefixMessage(missingUserMsg as never, {
      client: missingUserMsg.client as never,
      registry,
      moduleLoader: { isActive: () => true },
      services: {
        configService: { get: async () => "," },
        permits: {},
      } as never,
      logger: { error: vi.fn() },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(missingUserMsg.reply.mock.calls[0])).toContain(
      "BanMembers",
    );

    const missingBotMsg = makePrefixMessage({
      memberPerms: PermissionFlagsBits.BanMembers,
      botPerms: 0n,
    });
    await handlePrefixMessage(missingBotMsg as never, {
      client: missingBotMsg.client as never,
      registry,
      moduleLoader: { isActive: () => true },
      services: {
        configService: { get: async () => "," },
        permits: {},
      } as never,
      logger: { error: vi.fn() },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(missingBotMsg.reply.mock.calls[0])).toContain(
      "BanMembers",
    );

    const validMsg = makePrefixMessage({
      memberPerms: PermissionFlagsBits.BanMembers,
      botPerms: PermissionFlagsBits.BanMembers,
    });
    await handlePrefixMessage(validMsg as never, {
      client: validMsg.client as never,
      registry,
      moduleLoader: { isActive: () => true },
      services: {
        configService: { get: async () => "," },
        permits: {},
      } as never,
      logger: { error: vi.fn() },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
