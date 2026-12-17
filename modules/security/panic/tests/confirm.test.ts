import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import panicModule from "../index.ts";
import { readLockdown } from "../state.ts";

const userId = "222222222222222222";
const ownerId = "333333333333333333";
let sequence = 0;

function nextGuildId(): string {
  sequence += 1;
  return `guild-${sequence}`;
}

const config = {
  durationMinutes: 30,
  notifyOwners: false,
  lockedModules: ["mod"],
};

function createGuild(guildId: string) {
  return {
    id: guildId,
    name: "Guild",
    ownerId,
    iconURL: () => null,
    members: {
      fetch: vi.fn(async () => ({
        id: userId,
        permissions: { has: () => false },
        roles: { cache: new Map() },
      })),
    },
  } as never;
}

function createServices() {
  const guildId = nextGuildId();
  const guild = createGuild(guildId);
  const services = createMockModuleServices({
    moduleName: "panic",
    moduleConfig: {
      read: async () => config,
      save: async () => undefined,
    },
    config: {
      get: async (_guildId: string, key: string) =>
        key === "security" ? { logChannelId: null } : undefined,
      set: async () => undefined,
      getAll: async () => ({}),
      update: async (_guildId: string, _key: string, updater) =>
        updater(undefined),
      reset: async () => undefined,
    },
    client: {
      guilds: { cache: new Map([[guildId, guild]]) },
      users: { fetch: async () => null },
    } as never,
  });
  return { guild, guildId, services };
}

function startCommand(guild: unknown, guildId: string) {
  return {
    guild,
    guildId,
    user: { id: userId },
    options: {
      getSubcommand: () => "start",
      getInteger: () => 15,
      getString: () => "raid",
    },
    reply: vi.fn(async () => undefined),
    deferred: false,
    replied: false,
    isRepliable: () => true,
  };
}

function confirmButton(
  action: "confirm" | "cancel",
  guild: unknown,
  guildId: string,
  actingUserId = userId,
) {
  return {
    isButton: () => true,
    customId: `lumi:panic:${action}:${guildId}:${userId}`,
    user: { id: actingUserId },
    guildId,
    guild,
    channelId: "444444444444444444",
    reply: vi.fn(async () => undefined),
    deferUpdate: vi.fn(async () => undefined),
    editReply: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
  };
}

const runListener = async (interaction: unknown, services: unknown) =>
  (
    panicModule.listeners[0]!.handler as unknown as (
      interaction: unknown,
      services: unknown,
    ) => Promise<void>
  )(interaction, services);

const runCommand = async (interaction: unknown, services: unknown) =>
  panicModule.commands[0]!.execute(interaction as never, services as never);

describe("panic confirmation", () => {
  it("asks before engaging and leaves lockdown off", async () => {
    const { guild, guildId, services } = createServices();
    const interaction = startCommand(guild, guildId);

    await runCommand(interaction, services);

    expect(interaction.reply).toHaveBeenCalledTimes(1);
    await expect(readLockdown(services, guildId)).resolves.toBeNull();
  });

  it("engages lockdown only after the confirm button", async () => {
    const { guild, guildId, services } = createServices();

    await runCommand(startCommand(guild, guildId), services);
    await runListener(confirmButton("cancel", guild, guildId), services);
    await expect(readLockdown(services, guildId)).resolves.toBeNull();

    await runCommand(startCommand(guild, guildId), services);
    await runListener(confirmButton("confirm", guild, guildId), services);

    const state = await readLockdown(services, guildId);
    expect(state).not.toBeNull();
    expect(state?.reason).toBe("raid");
    expect(state?.lockedModules).toEqual(["mod"]);
  });

  it("refuses a confirm clicked by someone else", async () => {
    const { guild, guildId, services } = createServices();
    const other = confirmButton(
      "confirm",
      guild,
      guildId,
      "999999999999999999",
    );

    await runCommand(startCommand(guild, guildId), services);
    await runListener(other, services);

    expect(other.reply).toHaveBeenCalledTimes(1);
    await expect(readLockdown(services, guildId)).resolves.toBeNull();
  });
});
