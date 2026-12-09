import { ChannelType, SlashCommandBuilder } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommandGuards } from "../../src/core/commandGuards.ts";
import {
  BoundedResponseScheduler,
  createCommandPolicyCommand,
  resolveAutoDeleteDelayMs,
} from "../../src/core/commandPolicy.ts";
import { CommandRegistry } from "../../src/core/modules.ts";

const OriginalOwnerIds = process.env.OWNER_IDS;

beforeEach(() => {
  delete process.env.OWNER_IDS;
});

afterEach(() => {
  if (OriginalOwnerIds === undefined) delete process.env.OWNER_IDS;
  else process.env.OWNER_IDS = OriginalOwnerIds;
});

interface GuardSettings {
  commands?: unknown;
  channels?: unknown;
}

function guardInput(
  command: Record<string, unknown>,
  settings: GuardSettings,
  overrides: Record<string, unknown> = {},
) {
  const replyError = vi.fn(
    async (_title: string, _body: string) => undefined,
  );
  return {
    command,
    client: {},
    services: {
      redis: undefined,
      db: { cache: { distributed: false } },
      permits: {},
      configService: {
        get: async (_guildId: string, key: string) =>
          key === "commands"
            ? settings.commands
            : key === "channels"
              ? settings.channels
              : undefined,
      },
      observability: { logger: { warn: vi.fn() } },
    },
    moduleLoader: { isEnabled: () => true },
    guildId: "guild",
    guildOwnerId: "owner",
    channelId: "channel",
    userId: "user",
    roleIds: [],
    memberPermissions: null,
    hasMember: true,
    replyError,
    ...overrides,
  };
}

function policyCommand(
  name: string,
  module: string | null,
  overrides: Record<string, unknown> = {},
) {
  return {
    module,
    data: { name, default_member_permissions: null },
    execute: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("command disabling", () => {
  it("blocks an exact disabled command with a clear card", async () => {
    const input = guardInput(policyCommand("balance", "economy"), {
      commands: { disabled: ["balance"] },
    });

    const result = await runCommandGuards(input as never);

    expect(result.allowed).toBe(false);
    expect(input.replyError).toHaveBeenCalledWith(
      "Command Disabled",
      expect.stringContaining("/balance"),
    );
  });

  it("shows the disabled card for prefix commands when silent is false", async () => {
    const input = guardInput(policyCommand("balance", "economy"), {
      commands: { disabled: ["balance"], silent: false },
    }, { prefix: true });

    const result = await runCommandGuards(input as never);

    expect(result.allowed).toBe(false);
    expect(input.replyError).toHaveBeenCalledWith(
      "Command Disabled",
      expect.stringContaining("balance"),
    );
  });

  it("blocks every command matched by a module wildcard", async () => {
    const blocked = await runCommandGuards(
      guardInput(policyCommand("balance", "economy"), {
        commands: { disabled: ["economy.*"] },
      }) as never,
    );
    const allowed = await runCommandGuards(
      guardInput(policyCommand("ban", "mod"), {
        commands: { disabled: ["economy.*"] },
      }) as never,
    );

    expect(blocked.allowed).toBe(false);
    expect(allowed.allowed).toBe(true);
  });

  it("applies per-channel disabling only inside that channel", async () => {
    const settings = {
      commands: { channels: { "channel-b": ["balance"] } },
    };
    const otherChannel = await runCommandGuards(
      guardInput(policyCommand("balance", "economy"), settings, {
        channelId: "channel-a",
      }) as never,
    );
    const restrictedChannel = await runCommandGuards(
      guardInput(policyCommand("balance", "economy"), settings, {
        channelId: "channel-b",
      }) as never,
    );

    expect(otherChannel.allowed).toBe(true);
    expect(restrictedChannel.allowed).toBe(false);
  });

  it("lets bot owners and the guild owner bypass a disable rule", async () => {
    process.env.OWNER_IDS = "bot-owner";
    const settings = { commands: { disabled: ["balance"] } };

    const botOwner = await runCommandGuards(
      guardInput(policyCommand("balance", "economy"), settings, {
        userId: "bot-owner",
      }) as never,
    );
    const guildOwner = await runCommandGuards(
      guardInput(policyCommand("balance", "economy"), settings, {
        userId: "owner",
      }) as never,
    );

    expect(botOwner.allowed).toBe(true);
    expect(guildOwner.allowed).toBe(true);
  });

  it("never disables admin or owner commands, even through a wildcard", async () => {
    const adminInput = guardInput(
      policyCommand("lumi", null, { requiresAdmin: true }),
      { commands: { disabled: ["core.*", "lumi"] } },
    );
    const ownerInput = guardInput(
      policyCommand("owner", null, { ownerOnly: true }),
      { commands: { disabled: ["core.*", "owner"] } },
    );

    await runCommandGuards(adminInput as never);
    await runCommandGuards(ownerInput as never);

    expect(adminInput.replyError.mock.calls.map((call) => call[0])).not.toContain(
      "Command Disabled",
    );
    expect(ownerInput.replyError.mock.calls.map((call) => call[0])).not.toContain(
      "Command Disabled",
    );
  });
});

describe("ignored channels", () => {
  const settings = { channels: { ignored: ["channel"] } };

  it("silently ignores prefix commands in an ignored channel", async () => {
    const input = guardInput(policyCommand("balance", "economy"), settings, {
      prefix: true,
    });

    const result = await runCommandGuards(input as never);

    expect(result.allowed).toBe(false);
    expect(input.replyError).not.toHaveBeenCalled();
  });

  it("replies with a short ephemeral card for slash commands", async () => {
    const input = guardInput(policyCommand("balance", "economy"), settings);

    const result = await runCommandGuards(input as never);

    expect(result.allowed).toBe(false);
    expect(input.replyError).toHaveBeenCalledWith(
      "Ignored Channel",
      expect.stringContaining("ignored"),
    );
  });

  it("ignores channel categories such as threads", async () => {
    const input = guardInput(
      policyCommand("balance", "economy"),
      { channels: { ignoredCategories: ["threads"] } },
      { channel: { type: ChannelType.PrivateThread } },
    );

    const result = await runCommandGuards(input as never);

    expect(result.allowed).toBe(false);
  });

  it("lets owners run commands in an ignored channel", async () => {
    process.env.OWNER_IDS = "bot-owner";
    const input = guardInput(policyCommand("balance", "economy"), settings, {
      userId: "bot-owner",
    });

    const result = await runCommandGuards(input as never);

    expect(result.allowed).toBe(true);
  });
});

describe("response auto-delete", () => {
  it("converts configured seconds into milliseconds", () => {
    expect(
      resolveAutoDeleteDelayMs(
        { channels: { autoDeleteResponses: 30 } },
        { channelId: "channel" },
      ),
    ).toBe(30_000);
    expect(
      resolveAutoDeleteDelayMs(
        { channels: { autoDeleteResponses: 0 } },
        { channelId: "channel" },
      ),
    ).toBe(0);
  });

  it("never deletes cards in modlog, verification, or ticket channels", () => {
    const settings = {
      channels: { autoDeleteResponses: 30 },
      security: { logChannelId: "modlog" },
      verification: { verificationChannelId: "verify" },
      tickets: {
        transcriptChannelId: "transcripts",
        slaStaffChannelId: "sla",
      },
      logChannels: { message: "message-log" },
    };

    for (const channelId of [
      "modlog",
      "verify",
      "transcripts",
      "sla",
      "message-log",
    ]) {
      expect(resolveAutoDeleteDelayMs(settings, { channelId })).toBe(0);
    }
  });

  it("protects ticket threads while the tickets module is enabled", () => {
    const settings = { channels: { autoDeleteResponses: 30 } };
    const thread = { isThread: () => true };

    expect(
      resolveAutoDeleteDelayMs(settings, {
        channelId: "ticket",
        channel: thread,
        ticketsEnabled: true,
      }),
    ).toBe(0);
    expect(
      resolveAutoDeleteDelayMs(settings, {
        channelId: "ticket",
        channel: thread,
        ticketsEnabled: false,
      }),
    ).toBe(30_000);
  });

  it("bounds the pending-deletion queue and clears timers", async () => {
    vi.useFakeTimers();
    try {
      const scheduler = new BoundedResponseScheduler(2);
      const task = vi.fn(async () => undefined);

      expect(scheduler.schedule(task, 0)).toBe(false);
      expect(scheduler.schedule(task, 1_000)).toBe(true);
      expect(scheduler.schedule(task, 1_000)).toBe(true);
      expect(scheduler.schedule(task, 1_000)).toBe(false);
      expect(scheduler.size).toBe(2);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(task).toHaveBeenCalledTimes(2);
      expect(scheduler.size).toBe(0);

      expect(scheduler.schedule(task, 1_000)).toBe(true);
      scheduler.clear();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(task).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

function memoryConfig() {
  const settings: Record<string, unknown> = {};
  return {
    get: async (_guildId: string, key: string) => settings[key],
    getAll: async () => settings,
    update: async (
      _guildId: string,
      key: string,
      updater: (value: unknown) => unknown,
    ) => {
      settings[key] = updater(settings[key]);
      return settings[key];
    },
    snapshot: () => settings,
  };
}

function policyRegistry() {
  const registry = new CommandRegistry();
  registry.add({
    module: null,
    data: new SlashCommandBuilder().setName("ping").setDescription("Ping"),
    execute: vi.fn(async () => undefined),
  });
  registry.add({
    module: "economy",
    data: new SlashCommandBuilder()
      .setName("balance")
      .setDescription("Balance"),
    execute: vi.fn(async () => undefined),
  });
  registry.add({
    module: null,
    requiresAdmin: true,
    data: new SlashCommandBuilder().setName("lumi").setDescription("Panel"),
    execute: vi.fn(async () => undefined),
  });
  return registry;
}

function policyInteraction(
  subcommand: string,
  options: Record<string, unknown> = {},
  group: string | null = null,
) {
  const reply = vi.fn(async () => undefined);
  return {
    interaction: {
      guildId: "guild",
      user: { id: "user" },
      guild: { ownerId: "owner" },
      channelId: "channel",
      reply,
      options: {
        getSubcommand: () => subcommand,
        getSubcommandGroup: () => group,
        getString: (name: string) => options[name] ?? null,
        getChannel: (name: string) => options[name] ?? null,
        getInteger: (name: string) => options[name] ?? null,
        getBoolean: (name: string) => options[name] ?? null,
      },
    },
    reply,
  };
}

describe("/command-policy validation", () => {
  it("rejects unknown command names without writing policy", async () => {
    const config = memoryConfig();
    const command = createCommandPolicyCommand({
      registry: policyRegistry(),
      configService: config,
    });
    const { interaction, reply } = policyInteraction("disable", {
      command: "does-not-exist",
    });

    await command.execute(interaction as never, {} as never);

    expect(config.snapshot()).toEqual({});
    expect(JSON.stringify(reply.mock.calls[0])).toContain("No registered command");
  });

  it("rejects disabling an admin command", async () => {
    const config = memoryConfig();
    const command = createCommandPolicyCommand({
      registry: policyRegistry(),
      configService: config,
    });
    const { interaction, reply } = policyInteraction("disable", {
      command: "lumi",
    });

    await command.execute(interaction as never, {} as never);

    expect(config.snapshot()).toEqual({});
    expect(JSON.stringify(reply.mock.calls[0])).toContain("admin or owner command");
  });

  it("stores exact names and module wildcards", async () => {
    const config = memoryConfig();
    const command = createCommandPolicyCommand({
      registry: policyRegistry(),
      configService: config,
    });

    const exact = policyInteraction("disable", { command: "balance" });
    await command.execute(exact.interaction as never, {} as never);
    const wildcard = policyInteraction("disable", { command: "economy.*" });
    await command.execute(wildcard.interaction as never, {} as never);

    expect(config.snapshot().commands).toMatchObject({
      disabled: ["balance", "economy.*"],
    });
  });

  it("refuses to enable a command hidden by a wildcard", async () => {
    const config = memoryConfig();
    await config.update("guild", "commands", () => ({
      disabled: ["economy.*"],
    }));
    const command = createCommandPolicyCommand({
      registry: policyRegistry(),
      configService: config,
    });
    const { interaction, reply } = policyInteraction("enable", {
      command: "balance",
    });

    await command.execute(interaction as never, {} as never);

    expect(JSON.stringify(reply.mock.calls[0])).toContain("economy.*");
    expect(config.snapshot().commands).toMatchObject({
      disabled: ["economy.*"],
    });
  });

  it("clears a stale entry for a command that is no longer loaded", async () => {
    const config = memoryConfig();
    await config.update("guild", "commands", () => ({
      disabled: ["ghost", "unloaded.*"],
    }));
    const command = createCommandPolicyCommand({
      registry: policyRegistry(),
      configService: config,
    });
    const { interaction } = policyInteraction("enable", { command: "ghost" });

    await command.execute(interaction as never, {} as never);

    expect(config.snapshot().commands).toMatchObject({
      disabled: ["unloaded.*"],
    });
  });

  it("stores per-channel disables without changing global policy", async () => {
    const config = memoryConfig();
    const command = createCommandPolicyCommand({
      registry: policyRegistry(),
      configService: config,
    });
    const { interaction } = policyInteraction(
      "disable",
      { command: "balance", channel: { id: "chan-1" } },
      "channel",
    );

    await command.execute(interaction as never, {} as never);

    expect(config.snapshot().commands).toMatchObject({
      disabled: [],
      channels: { "chan-1": ["balance"] },
    });
  });

  it("stores channel ignores and auto-delete seconds", async () => {
    const config = memoryConfig();
    const command = createCommandPolicyCommand({
      registry: policyRegistry(),
      configService: config,
    });

    const ignore = policyInteraction("ignore", { channel: { id: "chan-2" } });
    await command.execute(ignore.interaction as never, {} as never);
    const autoDelete = policyInteraction("auto-delete", { seconds: 45 });
    await command.execute(autoDelete.interaction as never, {} as never);

    expect(config.snapshot().channels).toMatchObject({
      ignored: ["chan-2"],
      autoDeleteResponses: 45,
    });
  });

  it("requires exactly one channel or category selector", async () => {
    const config = memoryConfig();
    const command = createCommandPolicyCommand({
      registry: policyRegistry(),
      configService: config,
    });
    const { interaction, reply } = policyInteraction("ignore", {});

    await command.execute(interaction as never, {} as never);

    expect(config.snapshot()).toEqual({});
    expect(JSON.stringify(reply.mock.calls[0])).toContain("exactly one");
  });
});
