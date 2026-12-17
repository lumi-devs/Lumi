import type { ModuleServices } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { getStoredJson, securityKey } from "../../../shared/security.ts";
import verificationModule from "../index.ts";

const guildId = "123456789012345678";
const userId = "111111111111111111";
const verifiedRole = "222222222222222222";
const pendingRole = "333333333333333333";

const pendingKey = () =>
  securityKey("verification", "pending", guildId, userId);
const pendingSetKey = () => securityKey("verification", "pending-set", guildId);

interface Pending {
  expiresAt: number;
  challenge: { question: string; answer: string };
  attempts: number;
  delivered: string;
}

function member(options: { dmFails?: boolean } = {}) {
  const add = vi.fn(async () => undefined);
  const remove = vi.fn(async () => undefined);
  const kick = vi.fn(async () => undefined);
  const send = options.dmFails
    ? vi.fn(async () => {
        throw new Error("Cannot send messages to this user");
      })
    : vi.fn(async () => ({}));
  const value = {
    id: userId,
    user: { avatar: "hash", createdTimestamp: Date.now() - 86_400_000 * 900 },
    send,
    kick,
    roles: {
      add,
      remove,
      cache: new Map([[pendingRole, { id: pendingRole }]]),
    },
    guild: undefined as unknown,
  };
  return { value, add, remove, kick, send };
}

function harness(options: { mode?: string; dmFails?: boolean; channel?: boolean } = {}) {
  const config: {
    verifiedRoleId: string;
    pendingRoleId: string;
    verificationChannelId: string | null;
    timeoutMinutes: number;
    kickOnTimeout: boolean;
    mode: string;
    target: string;
    webBaseUrl: string | null;
  } = {
    verifiedRoleId: verifiedRole,
    pendingRoleId: pendingRole,
    verificationChannelId: "444444444444444444",
    timeoutMinutes: 10,
    kickOnTimeout: true,
    mode: options.mode ?? "emoji",
    target: "everyone",
    webBaseUrl: null,
  };

  const channelSend = vi.fn(async () => ({}));
  const channel = {
    isTextBased: () => true,
    send: channelSend,
  };
  const guild = {
    id: guildId,
    name: "Guild",
    ownerId: "999999999999999999",
    iconURL: () => null,
    systemChannelId: "444444444444444444",
    channels: {
      cache: new Map<string, unknown>(),
      fetch: vi.fn(async () => channel),
    },
    roles: {
      cache: new Map([
        [
          config.verifiedRoleId,
          {
            id: config.verifiedRoleId,
            name: "Verified",
            position: 1,
            managed: false,
          },
        ],
      ]),
      fetch: vi.fn(async () => null),
    },
    members: {
      me: {
        id: "888888888888888888",
        roles: {
          highest: { position: 100, comparePositionTo: () => 1 },
        },
        permissions: { has: () => true },
      },
      fetch: vi.fn(async () => memberValue.value),
    },
  } as never;
  const memberValue = member({ dmFails: options.dmFails });
  memberValue.value.guild = guild;

  const services = createMockModuleServices({
    moduleName: "verification",
    moduleConfig: { read: async () => config, save: async () => undefined },
    config: {
      get: async (_guildId: string, key: string) =>
        key === "security"
          ? { logChannelId: null, quarantineRoleId: null, trustedRoleIds: [] }
          : undefined,
      set: async () => undefined,
      getAll: async () => ({}),
      update: async (_guildId: string, _key: string, updater) =>
        updater(undefined),
      reset: async () => undefined,
    },
    db: { cache: { distributed: true } as never },
    client: {
      channels: { fetch: vi.fn(async () => channel) },
      guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild },
    } as never,
  });

  return { services, guild, member: memberValue, channelSend, config };
}

const join = (services: ModuleServices, value: unknown) =>
  (
    verificationModule.listeners[0]!.handler as unknown as (
      member: unknown,
      services: ModuleServices,
    ) => Promise<void>
  )(value, services);

const interact = (services: ModuleServices, interaction: unknown) =>
  (
    verificationModule.listeners[2]!.handler as unknown as (
      interaction: unknown,
      services: ModuleServices,
    ) => Promise<void>
  )(interaction, services);

function buttonInteraction() {
  return {
    isButton: () => true,
    isModalSubmit: () => false,
    customId: `lumi:verify:${guildId}:${userId}`,
    user: { id: userId },
    guildId,
    showModal: vi.fn(async () => undefined),
    reply: vi.fn(async () => undefined),
  };
}

function modalInteraction(answer: string) {
  return {
    isButton: () => false,
    isModalSubmit: () => true,
    customId: `lumi:verify:answer:${guildId}:${userId}`,
    user: { id: userId },
    guildId,
    fields: { getTextInputValue: () => answer },
    deferReply: vi.fn(async () => undefined),
    editReply: vi.fn(async () => undefined),
  };
}

describe("verification challenge", () => {
  it("falls back to a channel prompt when the DM fails", async () => {
    const { services, member, channelSend } = harness({ dmFails: true });
    await join(services, member.value);

    expect(channelSend).toHaveBeenCalledTimes(1);
    const pending = (await getStoredJson<Pending>(
      services,
      pendingKey(),
    )) as Pending;
    expect(pending.delivered).toBe("channel");
    expect(pending.challenge.question.length).toBeGreaterThan(0);
  });

  it("opens a challenge modal instead of granting on click", async () => {
    const { services, member } = harness();
    await join(services, member.value);

    const interaction = buttonInteraction();
    await interact(services, interaction);

    expect(interaction.showModal).toHaveBeenCalledTimes(1);
    expect(member.add).not.toHaveBeenCalledWith(
      verifiedRole,
      "Verification complete",
    );
  });

  it("rejects a wrong answer and keeps the member pending", async () => {
    const { services, member } = harness();
    await join(services, member.value);

    const interaction = modalInteraction("definitely-not-the-answer");
    await interact(services, interaction);

    expect(member.add).not.toHaveBeenCalledWith(
      verifiedRole,
      "Verification complete",
    );
    const pending = (await getStoredJson<Pending>(
      services,
      pendingKey(),
    )) as Pending;
    expect(pending.attempts).toBe(1);
  });

  it("grants the verified role for the correct answer", async () => {
    const { services, member } = harness();
    await join(services, member.value);
    const pending = (await getStoredJson<Pending>(
      services,
      pendingKey(),
    )) as Pending;

    const interaction = modalInteraction(pending.challenge.answer);
    await interact(services, interaction);

    expect(member.add).toHaveBeenCalledWith(
      verifiedRole,
      "Verification complete",
    );
    await expect(getStoredJson(services, pendingKey())).resolves.toBeNull();
  });

  it("never kicks a member whose prompt could not be delivered", async () => {
    const { services, guild, member, config } = harness({ dmFails: true });
    config.verificationChannelId = null;
    (guild as unknown as { systemChannelId: string | null }).systemChannelId =
      null;
    (services.client.channels.fetch as unknown as () => Promise<null>) =
      async () => null;
    await join(services, member.value);

    await services.db.cache.set(
      pendingKey(),
      {
        userId,
        expiresAt: Date.now() - 1000,
        challenge: { question: "q", answer: "a" },
        attempts: 0,
        delivered: "none",
      },
      undefined,
    );
    await services.db.cache.sAdd(pendingSetKey(), userId);

    const sweep = verificationModule.tasks[0]!;
    await sweep.handler(services);

    expect(member.kick).not.toHaveBeenCalled();
    expect(member.remove).toHaveBeenCalledWith(
      pendingRole,
      "Verification prompt undelivered",
    );
  });

  it("kicks on timeout only when the prompt was delivered", async () => {
    const { services, member } = harness();
    await services.db.cache.set(
      pendingKey(),
      {
        userId,
        expiresAt: Date.now() - 1000,
        challenge: { question: "q", answer: "a" },
        attempts: 0,
        delivered: "dm",
      },
      undefined,
    );
    await services.db.cache.sAdd(pendingSetKey(), userId);

    await verificationModule.tasks[0]!.handler(services);
    expect(member.kick).toHaveBeenCalledTimes(1);
  });
});
