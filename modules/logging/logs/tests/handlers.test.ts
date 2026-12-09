import type { ModuleServices } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { Message, PartialMessage } from "discord.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { onMessageDelete } from "../events/messages.js";
import { logRuntime } from "../runtime.js";

const handler = onMessageDelete.handler as unknown as (
  message: Message | PartialMessage,
  services: ModuleServices,
) => Promise<void>;

function harness(config: Record<string, unknown>) {
  const warn = vi.fn();
  const send = vi.fn(async () => undefined);
  const channel = {
    id: "channel-1",
    guildId: "guild-1",
    isTextBased: () => true,
    guild: { members: { me: { id: "bot-1" } } },
    permissionsFor: () => ({ has: () => true }),
    send,
  };

  const services = createMockModuleServices({
    moduleName: "logs",
    moduleConfig: {
      read: async () => config,
      save: async () => undefined,
    },
    modules: { isEnabled: () => true },
    observability: { logger: { warn } },
  });
  const client = services.client as unknown as {
    channels: { cache: Map<string, unknown>; fetch: () => Promise<unknown> };
  };
  client.channels = {
    cache: new Map([["channel-1", channel]]),
    fetch: async () => channel,
  };
  return { services, send, warn };
}

function message(overrides: Record<string, unknown> = {}) {
  return {
    inGuild: () => true,
    guild: { id: "guild-1", name: "Test Guild", shardId: 0 },
    guildId: "guild-1",
    channelId: "channel-2",
    id: "message-1",
    content: "secret",
    author: {
      id: "user-1",
      bot: false,
      displayAvatarURL: () => "https://cdn.example/avatar.png",
    },
    attachments: new Map(),
    ...overrides,
  } as unknown as Message | PartialMessage;
}

describe("message delete listener", () => {
  beforeEach(() => {
    logRuntime.reset();
  });

  it("posts once for repeated gateway events", async () => {
    const { services, send } = harness({
      messageLogChannel: "channel-1",
    });
    const event = message();

    await handler(event, services);
    await handler(event, services);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("skips ignored channels", async () => {
    const { services, send } = harness({
      messageLogChannel: "channel-1",
      ignoredChannels: ["channel-2"],
    });
    await handler(message(), services);
    expect(send).not.toHaveBeenCalled();
  });

  it("skips messages authored by bots", async () => {
    const { services, send } = harness({
      messageLogChannel: "channel-1",
    });
    await handler(
      message({
        author: { id: "bot-2", bot: true, displayAvatarURL: () => "" },
      }),
      services,
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a guild outside this shard", async () => {
    const { services, send } = harness({
      messageLogChannel: "channel-1",
    });
    (services.client as unknown as { shard: { ids: number[] } }).shard = {
      ids: [0],
    };
    await handler(
      message({
        guild: { id: "guild-1", name: "Test Guild", shardId: 1 },
      }),
      services,
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("never throws when a configured channel is gone", async () => {
    const { services, warn } = harness({
      messageLogChannel: "missing-channel",
    });
    const client = services.client as unknown as {
      channels: { cache: Map<string, unknown>; fetch: () => Promise<unknown> };
    };
    client.channels.fetch = async () => {
      throw new Error("Unknown Channel");
    };

    await expect(handler(message(), services)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      "[logging] disabled log route until it is readable",
      expect.objectContaining({ reason: "channel missing" }),
    );
  });
});
