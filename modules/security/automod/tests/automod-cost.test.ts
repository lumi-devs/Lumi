import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import automodModule from "../index.ts";

const guildId = "123456789012345678";
const userId = "111111111111111111";

function harness() {
  const getAll = vi.fn(async () => ({
    automod: {},
    security: {
      logChannelId: null,
      quarantineRoleId: null,
      trustedRoleIds: [],
    },
  }));
  const explainPermit = vi.fn(async () => ({ allowed: false, rows: [] }));
  const moduleConfigRead = vi.fn(async () => ({}));

  const guild = {
    id: guildId,
    ownerId: "999999999999999999",
    name: "Guild",
    members: { me: null },
  };
  const member = {
    id: userId,
    permissions: { has: () => false },
    roles: { cache: new Map<string, unknown>() },
  };

  const services = createMockModuleServices({
    moduleName: "automod",
    moduleConfig: { read: moduleConfigRead, save: async () => undefined },
    config: {
      get: async (_guildId: string, key: string) =>
        key === "enforcePermits" ? false : undefined,
      set: async () => undefined,
      getAll,
      update: async (_guildId: string, _key: string, updater) =>
        updater(undefined),
      reset: async () => undefined,
    },
    permits: {
      explainPermit,
      hasWhitelistScope: vi.fn(async () => false),
    } as never,
    db: { cache: { distributed: true } as never },
  });

  const message = {
    inGuild: () => true,
    author: { bot: false, id: userId },
    guild,
    member,
    content: "hello there",
    channelId: "555555555555555555",
    mentions: {
      users: new Set<string>(),
      roles: new Set<string>(),
      everyone: false,
    },
    attachments: { size: 0 },
    channel: { isTextBased: () => true, send: async () => ({}) },
    delete: async () => ({}),
    reply: async () => ({}),
  };

  return { services, message, getAll, explainPermit, moduleConfigRead };
}

const onMessage = automodModule.listeners[0]!;
const run = (message: unknown, services: unknown) =>
  (
    onMessage.handler as unknown as (
      message: unknown,
      services: unknown,
    ) => Promise<void>
  )(message, services);

describe("automod per-message cost", () => {
  it("reads the settings blob once per message", async () => {
    const { services, message, getAll } = harness();
    await run(message, services);
    await run(message, services);

    expect(getAll).toHaveBeenCalledTimes(2);
    for (const call of getAll.mock.calls) {
      expect(call).toEqual([guildId]);
    }
  });

  it("caches the permit bypass decision across messages", async () => {
    const { services, message, explainPermit } = harness();
    await run(message, services);
    await run(message, services);
    await run(message, services);

    expect(explainPermit).toHaveBeenCalledTimes(1);
  });
});
