import { createCacheFacade } from "@lumi/db";
import type { ChatInputCommandInteraction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { handlePrefixMessage } from "../../src/core/prefix.ts";
import { createTestErrorStore } from "./fixtures/errorStore.js";

function fakeMessage(content: string) {
  const guild = {
    id: "guild",
    ownerId: "owner",
    members: { cache: new Map() },
  };

  return {
    partial: false,
    author: { bot: false, id: "user" },
    guild,
    guildId: guild.id,
    member: {
      id: "user",
      permissions: { has: () => true },
      roles: { cache: new Map() },
    },
    client: { user: { id: "bot" } },
    channel: { id: "channel" },
    channelId: "channel",
    content,
    createdTimestamp: Date.now(),
    reply: vi.fn(async () => undefined),
    fetch: vi.fn(async () => null),
  };
}

describe("prefix synthetic interaction", () => {
  it("exposes the source message and prefix to commands", async () => {
    const message = fakeMessage(",quote hello");
    const received: Record<string, unknown> = {};
    const command = {
      data: {
        name: "quote",
        toJSON: () => ({
          name: "quote",
          options: [{ name: "message", type: 3 }],
        }),
      },
      execute: async (interaction: unknown) => {
        const value = interaction as {
          sourceMessage: unknown;
          prefix: unknown;
          options: { getString: (name: string) => string | null };
        };
        received.sourceMessage = value.sourceMessage;
        received.prefix = value.prefix;
        received.message = value.options.getString("message");
      },
    };
    const context = {
      client: message.client,
      registry: {
        get: (name: string) => (name === "quote" ? command : undefined),
      },
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
        db: { cache: createCacheFacade(undefined) },
      },
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
    };

    await handlePrefixMessage(message as never, context as never);

    expect(received.sourceMessage).toBe(message);
    expect(received.prefix).toBe(",");
    expect(received.message).toBe("hello");
  });

  it("provides boolean replied/deferred getters and memberPermissions", async () => {
    const message = fakeMessage(",test");
    let checkedDeferred = false;
    let checkedReplied = false;
    let memberPermsPresent = false;

    const command = {
      data: {
        name: "test",
        toJSON: () => ({ name: "test", options: [] }),
      },
      execute: async (interaction: ChatInputCommandInteraction) => {
        expect(interaction.replied).toBe(false);
        expect(interaction.isChatInputCommand()).toBe(true);
        expect(interaction.isRepliable()).toBe(true);
        expect(interaction.memberPermissions).toBe(message.member.permissions);
        memberPermsPresent = true;

        await interaction.reply({ content: "ok" });
        expect(interaction.replied).toBe(true);
        checkedReplied = true;

        await interaction.deferReply();
        expect(interaction.deferred).toBe(true);
        checkedDeferred = true;
      },
    };
    const context = {
      client: message.client,
      registry: {
        get: (name: string) => (name === "test" ? command : undefined),
      },
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
        db: { cache: createCacheFacade(undefined) },
      },
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
    };

    await handlePrefixMessage(message as never, context as never);

    expect(memberPermsPresent).toBe(true);
    expect(checkedReplied).toBe(true);
    expect(checkedDeferred).toBe(true);
  });

  it("returns null for omitted boolean options and parses provided boolean values", async () => {
    const message = fakeMessage(",test true");
    let ran = false;

    const command = {
      data: {
        name: "test",
        toJSON: () => ({
          name: "test",
          options: [
            { name: "explicit", type: 5 },
            { name: "omitted", type: 5 },
          ],
        }),
      },
      execute: async (interaction: ChatInputCommandInteraction) => {
        expect(interaction.options.getBoolean("explicit")).toBe(true);
        expect(interaction.options.getBoolean("omitted")).toBe(null);
        ran = true;
      },
    };

    const context = {
      client: message.client,
      registry: {
        get: (name: string) => (name === "test" ? command : undefined),
      },
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
        db: { cache: createCacheFacade(undefined) },
      },
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
    };

    await handlePrefixMessage(message as never, context as never);
    expect(ran).toBe(true);
  });

  it("captures multi-word trailing string arguments for commands like ,play", async () => {
    const message = fakeMessage(",play lo-fi beats to study to");
    let capturedQuery: string | null = null;
    const command = {
      data: {
        name: "play",
        toJSON: () => ({
          name: "play",
          options: [{ name: "query", type: 3 }],
        }),
      },
      execute: async (interaction: ChatInputCommandInteraction) => {
        capturedQuery = interaction.options.getString("query");
      },
    };

    const context = {
      client: message.client,
      registry: {
        get: (name: string) => (name === "play" ? command : undefined),
      },
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
        db: { cache: createCacheFacade(undefined) },
      },
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
    };

    await handlePrefixMessage(message as never, context as never);
    expect(capturedQuery).toBe("lo-fi beats to study to");
  });

  it("skips mention-only options when a positional token cannot fill them", async () => {
    const message = fakeMessage(",snipe 2");
    let channel: string | null = "unset";
    let index: number | null = null;
    const command = {
      data: {
        name: "snipe",
        toJSON: () => ({
          name: "snipe",
          options: [
            { name: "channel", type: 7 },
            { name: "index", type: 4 },
          ],
        }),
      },
      execute: async (interaction: ChatInputCommandInteraction) => {
        channel = interaction.options.getString("channel");
        index = interaction.options.getInteger("index");
      },
    };

    const context = {
      client: message.client,
      registry: {
        get: (name: string) => (name === "snipe" ? command : undefined),
      },
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
        db: { cache: createCacheFacade(undefined) },
      },
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
    };

    await handlePrefixMessage(message as never, context as never);
    expect(channel).toBe(null);
    expect(index).toBe(2);
  });

  it("fills a channel option before the trailing index", async () => {
    const message = fakeMessage(",snipe <#1580153251586637886> 2");
    let channel: string | null = null;
    let index: number | null = null;
    const command = {
      data: {
        name: "snipe",
        toJSON: () => ({
          name: "snipe",
          options: [
            { name: "channel", type: 7 },
            { name: "index", type: 4 },
          ],
        }),
      },
      execute: async (interaction: ChatInputCommandInteraction) => {
        channel = interaction.options.getString("channel");
        index = interaction.options.getInteger("index");
      },
    };

    const context = {
      client: message.client,
      registry: {
        get: (name: string) => (name === "snipe" ? command : undefined),
      },
      moduleLoader: { isEnabled: () => true },
      services: {
        configService: { get: async () => ",", getAll: async () => ({}) },
        permits: {},
        db: { cache: createCacheFacade(undefined) },
      },
      logger: { error: vi.fn() },
      errorStore: createTestErrorStore(),
    };

    await handlePrefixMessage(message as never, context as never);
    expect(channel).toBe("<#1580153251586637886>");
    expect(index).toBe(2);
  });
});
