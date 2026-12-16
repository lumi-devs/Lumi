import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { GuildBasedChannel, Message } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import stickyModule from "../index.ts";
import { getSticky, renderStickyContent, setSticky } from "../store.ts";

const onMessageCreate = stickyModule.listeners.find(
  (l) => l.event === "messageCreate",
)!;
const onMessageDelete = stickyModule.listeners.find(
  (l) => l.event === "messageDelete",
)!;
const onChannelDelete = stickyModule.listeners.find(
  (l) => l.event === "channelDelete",
)!;

describe("sticky messages", () => {
  it("renders template variables", () => {
    expect(
      renderStickyContent("Welcome to {servername} in {channel} ({membercount})", {
        guildName: "Lumi",
        guildId: "g1",
        memberCount: 42,
        channelId: "c1",
        channelName: "general",
      }),
    ).toBe("Welcome to Lumi in <#c1> (42)");
  });

  it("re-posts after threshold messages and deletes the previous sticky", async () => {
    const services = createMockModuleServices();
    await setSticky(services, "guild-1", {
      channelId: "chan-1",
      content: "Read rules in {channel}",
      lastMessageId: "old-msg",
      threshold: 2,
      messageCount: 0,
      createdBy: "user-1",
      updatedAt: 1,
    });

    const deleteMsg = vi.fn(async () => ({}));
    const sendMsg = vi.fn(async () => ({ id: "new-msg" }));
    const channel = {
      id: "chan-1",
      name: "rules",
      send: sendMsg,
      messages: { delete: deleteMsg },
    };

    const msg = {
      guild: { id: "guild-1", name: "Lumi", memberCount: 10 },
      channelId: "chan-1",
      channel,
      author: { id: "u2", username: "bob", bot: false },
      webhookId: null,
    } as unknown as Message;

    await (
      onMessageCreate.handler as (m: Message, s: typeof services) => Promise<void>
    )(msg, services);
    expect(sendMsg).not.toHaveBeenCalled();
    expect((await getSticky(services, "guild-1", "chan-1"))?.messageCount).toBe(
      1,
    );

    await (
      onMessageCreate.handler as (m: Message, s: typeof services) => Promise<void>
    )(msg, services);
    expect(deleteMsg).toHaveBeenCalledWith("old-msg");
    expect(sendMsg).toHaveBeenCalledTimes(1);
    const updated = await getSticky(services, "guild-1", "chan-1");
    expect(updated?.lastMessageId).toBe("new-msg");
    expect(updated?.messageCount).toBe(0);
  });

  it("clears lastMessageId when the sticky message is manually deleted", async () => {
    const services = createMockModuleServices();
    await setSticky(services, "guild-1", {
      channelId: "chan-1",
      content: "Pinned notice",
      lastMessageId: "sticky-1",
      threshold: 2,
      messageCount: 0,
      createdBy: "user-1",
      updatedAt: 1,
    });

    const deleted = {
      id: "sticky-1",
      guild: { id: "guild-1" },
      channelId: "chan-1",
    } as unknown as Message;

    await (
      onMessageDelete.handler as (m: Message, s: typeof services) => Promise<void>
    )(deleted, services);

    const updated = await getSticky(services, "guild-1", "chan-1");
    expect(updated?.lastMessageId).toBeNull();
    expect(updated?.messageCount).toBe(1);
  });

  it("removes sticky configuration when the channel is deleted", async () => {
    const services = createMockModuleServices();
    await setSticky(services, "guild-1", {
      channelId: "chan-1",
      content: "Pinned notice",
      lastMessageId: null,
      threshold: 2,
      messageCount: 0,
      createdBy: "user-1",
      updatedAt: 1,
    });

    await (
      onChannelDelete.handler as (
        c: GuildBasedChannel,
        s: typeof services,
      ) => Promise<void>
    )(
      { id: "chan-1", guild: { id: "guild-1" } } as unknown as GuildBasedChannel,
      services,
    );

    expect(await getSticky(services, "guild-1", "chan-1")).toBeNull();
  });
});
