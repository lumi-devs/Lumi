import { MessageFlags } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import afkModule from "../../modules/utility/afk/index.ts";
import {
  buildAfkMentionCard,
  buildAfkRemovalCard,
  buildAfkStatusCard,
  formatAfkDuration,
  sanitizeAfkReason,
} from "../../modules/utility/afk/ui.ts";

const containerOf = (card: any) =>
  JSON.parse(JSON.stringify(card.components[0]));

describe("afk cards", () => {
  it("renders the set status card", () => {
    const card = buildAfkStatusCard("set", "Lunch");
    const container = containerOf(card);

    expect(card.flags).toBe(MessageFlags.IsComponentsV2);
    expect(card).not.toHaveProperty("embeds");
    expect(container.accent_color).toBe(0x3ba55d);
    expect(
      container.components.map((component: any) => component.type),
    ).toEqual([10, 10, 10]);
    expect(container.components[0].content).toBe("## AFK set");
    expect(container.components[1].content).toBe(
      "-# Mentions will show this reason.",
    );
    expect(container.components[2].content).toBe("**Reason** — Lunch");
  });

  it("renders the updated status card", () => {
    const container = containerOf(buildAfkStatusCard("updated", "Dinner"));

    expect(container.accent_color).toBe(0x3ba55d);
    expect(container.components[0].content).toBe("## AFK updated");
    expect(container.components[2].content).toBe("**Reason** — Dinner");
  });

  it("renders the already-afk status card", () => {
    const container = containerOf(buildAfkStatusCard("already", "Lunch"));

    expect(container.accent_color).toBe(0x5865f2);
    expect(container.components[0].content).toBe("## Already AFK");
    expect(container.components[1].content).toBe("**Reason** — Lunch");
  });

  it("renders the welcome back card", () => {
    const container = containerOf(buildAfkRemovalCard("1h 2m"));

    expect(container.accent_color).toBe(0x3ba55d);
    expect(container.components[0].content).toBe("## Welcome back");
    expect(container.components[1].content).toBe("-# AFK removed.");
    expect(container.components[2].content).toBe("**Away for** — 1h 2m");
  });

  it("renders the who-mentioned card", () => {
    const card = buildAfkMentionCard("Alice", "Lunch", "5m");
    const container = containerOf(card);

    expect(card.flags).toBe(MessageFlags.IsComponentsV2);
    expect(card.allowedMentions).toEqual({ repliedUser: true });
    expect(card).not.toHaveProperty("embeds");
    expect(container.accent_color).toBe(0x5865f2);
    expect(container.components[0].content).toBe("## 💤 Alice is AFK");
    expect(container.components[1].content).toBe("**Reason** — Lunch");
    expect(container.components[2].content).toBe("**Away for** — 5m");
  });

  it("formats AFK durations", () => {
    expect(formatAfkDuration(0)).toBe("0s");
    expect(formatAfkDuration(90_000)).toBe("1m 30s");
    expect(formatAfkDuration(3_661_000)).toBe("1h 1m 1s");
    expect(formatAfkDuration(86_400_000)).toBe("1d");
  });

  it("sanitizes AFK reasons", () => {
    expect(sanitizeAfkReason("  lunch\n with   team  ", 200)).toBe(
      "lunch with team",
    );
    expect(sanitizeAfkReason("   ", 200)).toBe("AFK");
    expect(sanitizeAfkReason("abcdef", 3)).toBe("abc");
  });
});

describe("afk messageCreate listener", () => {
  const listener = afkModule.listeners?.find(
    (item) => item.event === "messageCreate",
  ) as { handler: (message: any, services: any) => Promise<void> } | undefined;

  function createMockServices(options?: {
    prefix?: string;
    mentionReply?: boolean;
    entries?: Array<{ userId: string; reason: string; createdAt: Date }>;
  }) {
    const deleteEntry = vi.fn(async () => undefined);
    const listEntries = vi.fn(async () => options?.entries ?? []);
    const isRemovalCooldown = vi.fn(async () => false);
    return {
      deleteEntry,
      listEntries,
      services: {
        config: {
          get: vi.fn(async (_guildId: string, key: string) =>
            key === "prefix" ? (options?.prefix ?? ".") : null,
          ),
        },
        moduleConfig: {
          read: vi.fn(async () => ({
            mentionReply: options?.mentionReply ?? true,
          })),
        },
        db: {
          utility: {
            afk: {
              listEntries,
              isRemovalCooldown,
              deleteEntry,
            },
          },
        },
        observability: { logger: { warn: vi.fn(), info: vi.fn() } },
      } as any,
    };
  }

  function createMockMessage(content: string) {
    const reply = vi.fn(async () => undefined);
    const setNickname = vi.fn(async () => undefined);
    return {
      reply,
      setNickname,
      message: {
        inGuild: () => true,
        guildId: "g1",
        content,
        author: { id: "u1", bot: false, username: "rebiz" },
        client: { user: { id: "bot1" } },
        member: { displayName: "[AFK] rebiz", setNickname },
        mentions: { users: new Map() },
        guild: { members: { cache: new Map() } },
        reply,
      } as any,
    };
  }

  it("ignores prefix .afk updates so it does not send welcome back", async () => {
    const { services, deleteEntry, listEntries } = createMockServices({
      prefix: ".",
      entries: [
        {
          userId: "u1",
          reason: "mewo",
          createdAt: new Date(Date.now() - 5000),
        },
      ],
    });
    const { message, reply, setNickname } = createMockMessage(".afk meow2");

    await listener?.handler(message, services);

    expect(listEntries).not.toHaveBeenCalled();
    expect(deleteEntry).not.toHaveBeenCalled();
    expect(setNickname).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it("ignores mention-prefix afk updates", async () => {
    const { services, deleteEntry } = createMockServices({
      prefix: ",",
      entries: [
        {
          userId: "u1",
          reason: "mewo",
          createdAt: new Date(Date.now() - 5000),
        },
      ],
    });
    const { message, reply } = createMockMessage("<@!bot1> afk meow2");

    await listener?.handler(message, services);

    expect(deleteEntry).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it("removes AFK and sends welcome back on normal messages", async () => {
    const { services, deleteEntry } = createMockServices({
      prefix: ".",
      entries: [
        {
          userId: "u1",
          reason: "mewo",
          createdAt: new Date(Date.now() - 5000),
        },
      ],
    });
    const { message, reply, setNickname } = createMockMessage("hello chat");

    await listener?.handler(message, services);

    expect(deleteEntry).toHaveBeenCalledWith("g1", "u1");
    expect(setNickname).toHaveBeenCalledWith("rebiz", "No longer AFK");
    expect(reply).toHaveBeenCalledTimes(1);
  });

  it("skips querying mentioned users when mentionReply is disabled", async () => {
    const { services, listEntries } = createMockServices({
      prefix: ".",
      mentionReply: false,
    });
    const { message } = createMockMessage("hey <@u2>");
    message.guildId = "g-mention-off";
    message.mentions.users.set("u2", {
      id: "u2",
      bot: false,
      username: "grave",
    });

    await listener?.handler(message, services);

    expect(listEntries).toHaveBeenCalledWith("g-mention-off", ["u1"]);
  });
});
