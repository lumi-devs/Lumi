import type { ModuleServices } from "@lumi/module-kit";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { CardReply } from "@lumi/ui";
import {
  type ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
} from "discord.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { editsnipeCommand, snipeCommand } from "../commands.js";
import { clearSnipeConfigCache } from "../config.js";
import { type SnipeEntryInput, snipeStore } from "../store.js";

const author = { id: "author-1", bot: false };

function storedMessage(
  messageId: string,
  overrides: Partial<SnipeEntryInput> = {},
): SnipeEntryInput {
  return {
    messageId,
    guildId: "guild-1",
    channelId: "channel-1",
    author,
    content: `content ${messageId}`,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

interface HarnessOptions {
  readonly canManageMessages?: boolean;
  readonly permitAllowed?: boolean;
  readonly config?: unknown;
  readonly index?: number;
}

function harness(options: HarnessOptions = {}) {
  const reply = vi.fn(async (_payload: CardReply) => undefined);
  const send = vi.fn(async () => undefined);
  const permissions = {
    has: (permission: bigint) =>
      options.canManageMessages === true &&
      permission === PermissionFlagsBits.ManageMessages,
  };
  const channel = {
    id: "channel-1",
    guildId: "guild-1",
    isTextBased: () => true,
    permissionsFor: () => permissions,
    send,
  };
  const guild = {
    id: "guild-1",
    ownerId: "owner-1",
    channels: {
      cache: new Map([["channel-1", channel]]),
      fetch: async () => channel,
    },
    members: {
      me: { id: "bot-1" },
      fetch: async () => null,
    },
  };
  const interaction = {
    guildId: "guild-1",
    channelId: "channel-1",
    guild,
    user: { id: "actor-1" },
    member: { roles: { cache: new Map() } },
    memberPermissions: permissions,
    options: {
      getChannel: () => null,
      getInteger: () => options.index ?? 1,
    },
    reply,
  } as unknown as ChatInputCommandInteraction;

  const services: ModuleServices = createMockModuleServices({
    moduleName: "snipe",
    moduleConfig: {
      read: async () => options.config,
      save: async () => undefined,
    },
    permits: {
      explainPermit: async () => ({ allowed: options.permitAllowed === true }),
    } as never,
  });

  return { interaction, services, reply, send };
}

function textOf(call: unknown): string {
  const card = call as CardReply;
  return JSON.stringify(card.components.map((component) => component.toJSON()));
}

describe("snipe commands", () => {
  beforeEach(() => {
    snipeStore.clear();
    clearSnipeConfigCache();
  });

  it("denies cached content to members without Manage Messages", async () => {
    snipeStore.recordDelete(storedMessage("m1", { content: "top secret" }));
    const { interaction, services, reply } = harness({
      canManageMessages: false,
      permitAllowed: true,
    });

    await snipeCommand.execute(interaction, services);

    expect(reply).toHaveBeenCalledTimes(1);
    const card = reply.mock.calls[0]?.[0];
    expect(textOf(card)).not.toContain("top secret");
    expect(textOf(card)).toContain("Manage Messages");
    expect(
      ((card as CardReply).flags ?? 0) & MessageFlags.Ephemeral,
    ).toBeTruthy();
  });

  it("allows the utility.snipe permit when moderators-only is off", async () => {
    snipeStore.recordDelete(storedMessage("m1", { content: "top secret" }));
    const { interaction, services, reply } = harness({
      canManageMessages: false,
      permitAllowed: true,
      config: { allowModeratorsOnly: false },
    });

    await snipeCommand.execute(interaction, services);

    expect(textOf(reply.mock.calls[0]?.[0])).toContain("top secret");
  });

  it("denies the permit when it is not granted", async () => {
    snipeStore.recordDelete(storedMessage("m1", { content: "top secret" }));
    const { interaction, services, reply } = harness({
      canManageMessages: false,
      permitAllowed: false,
      config: { allowModeratorsOnly: false },
    });

    await snipeCommand.execute(interaction, services);

    expect(textOf(reply.mock.calls[0]?.[0])).not.toContain("top secret");
  });

  it("renders the empty result card when nothing is cached", async () => {
    const { interaction, services, reply } = harness({
      canManageMessages: true,
    });

    await snipeCommand.execute(interaction, services);

    expect(textOf(reply.mock.calls[0]?.[0])).toContain("No deleted messages");
  });

  it("disables the feature when the stored config is invalid", async () => {
    snipeStore.recordDelete(storedMessage("m1", { content: "top secret" }));
    const { interaction, services, reply } = harness({
      canManageMessages: true,
      config: { maxAgeMinutes: 0 },
    });

    await snipeCommand.execute(interaction, services);

    const text = textOf(reply.mock.calls[0]?.[0]);
    expect(text).toContain("configuration is invalid");
    expect(text).not.toContain("top secret");
  });

  it("selects the requested index", async () => {
    snipeStore.recordDelete(storedMessage("m1", { content: "older message" }));
    snipeStore.recordDelete(storedMessage("m2", { content: "newer message" }));
    const { interaction, services, reply } = harness({
      canManageMessages: true,
      index: 2,
    });

    await snipeCommand.execute(interaction, services);

    const text = textOf(reply.mock.calls[0]?.[0]);
    expect(text).toContain("older message");
    expect(text).not.toContain("newer message");
  });

  it("reports an index beyond the cached entries", async () => {
    snipeStore.recordDelete(storedMessage("m1"));
    const { interaction, services, reply } = harness({
      canManageMessages: true,
      index: 2,
    });

    await snipeCommand.execute(interaction, services);

    const text = textOf(reply.mock.calls[0]?.[0]);
    expect(text).toContain("Nothing at that index");
    expect(text).toContain("Only **1**");
  });

  it("renders edit cache entries through editsnipe", async () => {
    snipeStore.recordEdit(
      storedMessage("m1", {
        content: "old version",
        afterContent: "new version",
      }),
    );
    const { interaction, services, reply } = harness({
      canManageMessages: true,
    });

    await editsnipeCommand.execute(interaction, services);

    const text = textOf(reply.mock.calls[0]?.[0]);
    expect(text).toContain("Edited message");
    expect(text).toContain("old version");
    expect(text).toContain("new version");
  });
});
