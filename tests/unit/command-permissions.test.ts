import {
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
} from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { handleInteraction } from "../../src/core/dispatch.ts";
import { CommandRegistry } from "../../src/core/modules.ts";
import { handlePrefixMessage } from "../../src/core/prefix.ts";
import { createTestErrorStore } from "./fixtures/errorStore.js";

function makeDispatchContext(
  registry: CommandRegistry,
  cacheOverride: Record<string, unknown> = {},
) {
  const prisma = {
    userBlacklist: { findUnique: async () => null },
    guildBlacklist: { findUnique: async () => null },
  };
  const cache = {
    distributed: false,
    async getOrLoad<T>(
      _key: string,
      _ttlMs: number,
      loader: () => Promise<T | null | undefined>,
    ): Promise<T | null> {
      return (await loader()) ?? null;
    },
    incr: async () => 1,
    incrBy: async () => 0,
    del: async () => undefined,
    takeLock: async () => async () => undefined,
    ...cacheOverride,
  };
  return {
    client: {},
    registry,
    moduleLoader: { isEnabled: () => true },
    services: {
      prisma,
      configService: {
        get: async () => false,
        getAll: async () => ({}),
      },
      permits: { explainPermit: async () => ({ allowed: false, rows: [] }) },
      db: { cache },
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
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
      } as never,
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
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
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
      } as never,
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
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
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
      } as never,
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("module commands outside a guild", () => {
  it("rejects a module command invoked in a DM as Server Only", async () => {
    const execute = vi.fn(async () => undefined);
    const registry = new CommandRegistry();
    registry.add({
      module: "economy",
      data: new SlashCommandBuilder().setName("balance").setDescription("Bal"),
      execute,
    });

    const interaction = {
      ...makeSlashInteraction({
        memberPerms: 0n,
        appPerms: 0n,
      }),
      guildId: null,
      guild: null,
      channelId: null,
      member: null,
      commandName: "balance",
    };
    const context = makeDispatchContext(registry);
    context.moduleLoader = { isEnabled: vi.fn(() => true) };

    await handleInteraction(interaction as never, context as never);

    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain(
      "Server Only",
    );
  });
});

describe("declarative concurrency", () => {
  function concurrencyCommand(limit: number) {
    return {
      module: null,
      concurrency: limit,
      timeoutMs: 5_000,
      data: new SlashCommandBuilder()
        .setName("slow")
        .setDescription("Slow command"),
      execute: vi.fn(async () => undefined),
    };
  }

  it("allows up to the declared number of concurrent runs", async () => {
    const command = concurrencyCommand(2);
    const registry = new CommandRegistry();
    registry.add(command as never);

    const running = vi.fn(async () => 1);
    const context = makeDispatchContext(registry, {
      distributed: true,
      incr: running,
    });
    const interaction = {
      ...makeSlashInteraction({ memberPerms: 0n, appPerms: 0n }),
      commandName: "slow",
    };

    await handleInteraction(interaction as never, context as never);

    expect(running).toHaveBeenCalledWith(
      "command-running:guild:user:slow",
      5_000,
    );
    expect(command.execute).toHaveBeenCalledTimes(1);
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("refuses a run over the limit and gives the slot back", async () => {
    const command = concurrencyCommand(2);
    const registry = new CommandRegistry();
    registry.add(command as never);

    const incrBy = vi.fn(async () => 2);
    const context = makeDispatchContext(registry, {
      distributed: true,
      incr: vi.fn(async () => 3),
      incrBy,
    });
    const interaction = {
      ...makeSlashInteraction({ memberPerms: 0n, appPerms: 0n }),
      commandName: "slow",
    };

    await handleInteraction(interaction as never, context as never);

    expect(command.execute).not.toHaveBeenCalled();
    expect(incrBy).toHaveBeenCalledWith("command-running:guild:user:slow", -1, 5_000);
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain(
      "Already Running",
    );
  });
});
