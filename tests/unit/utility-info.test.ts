import { describe, expect, it } from "vitest";
import utilityModule from "../../modules/utility/info/index.ts";

const infoCommand = utilityModule.commands.find(
  (command) => command.data.name === "info",
)!;

describe("info command", () => {
  it("replaces the legacy channel, role, and emoji commands", () => {
    const names = utilityModule.commands.map((command) => command.data.name);

    expect(names).toContain("info");
    expect(names).not.toContain("channelinfo");
    expect(names).not.toContain("roleinfo");
    expect(names).not.toContain("emojiinfo");
  });

  it("exposes user, channel, role, and emoji subcommands", () => {
    const data = infoCommand.data.toJSON();
    const options = "options" in data ? data.options : undefined;

    expect(options?.map((option) => option.name)).toEqual([
      "user",
      "channel",
      "role",
      "emoji",
    ]);
  });

  it("renders channel information", async () => {
    const replies: unknown[] = [];
    const interaction = {
      options: {
        getSubcommand: () => "channel",
        getChannel: () => ({
          id: "123456789012345678",
          name: "general",
          guildId: "987654321098765432",
          type: { toString: () => "GuildText" },
        }),
      },
      channel: null,
      reply: async (card: unknown) => {
        replies.push(card);
      },
    };

    await infoCommand.execute(interaction as never, {} as never);

    expect(JSON.stringify(replies[0])).toContain("Channel info");
  });

  it("renders a compact user profile with an avatar thumbnail", async () => {
    const replies: unknown[] = [];
    const interaction = {
      user: { id: "1" },
      options: {
        getSubcommand: () => "user",
        getUser: () => ({
          id: "123456789012345678",
          tag: "rebiz",
          username: "rebiz",
          displayName: "ReBiz",
          bot: false,
          createdAt: new Date("2019-01-01T00:00:00.000Z"),
          displayAvatarURL: () =>
            "https://cdn.discordapp.com/avatars/1/avatar-hash.png?size=256",
        }),
      },
      guild: { id: "987654321098765432", members: { cache: new Map() } },
      reply: async (card: unknown) => {
        replies.push(card);
      },
    };

    await infoCommand.execute(interaction as never, {} as never);

    const card = JSON.parse(JSON.stringify(replies[0]));
    const container = card.components[0];
    expect(container.accent_color).toBeUndefined();
    expect(JSON.stringify(container)).toContain("👤 ReBiz");
    expect(JSON.stringify(container)).toContain("@rebiz");
    expect(JSON.stringify(container)).toContain("**Username** — rebiz");
    expect(JSON.stringify(container)).toContain("https://cdn.discordapp.com");
    expect(JSON.stringify(container)).not.toContain("**ID**");
  });
});
