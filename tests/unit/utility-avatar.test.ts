import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import utilityModule from "../../modules/utility/info/index.ts";

const makeUser = (id: string, displayName: string) => ({
  id,
  displayName,
  avatar: "avatar-hash",
  displayAvatarURL: () =>
    `https://cdn.discordapp.com/avatars/${id}/avatar-hash.png?size=4096`,
});

const makeInteraction = (self: any, target: any) => {
  const replies: any[] = [];
  return {
    replies,
    interaction: {
      user: self,
      options: { getUser: () => target },
      reply: async (card: any) => {
        replies.push(card);
      },
    },
  };
};

const containerOf = (card: any) =>
  JSON.parse(JSON.stringify(card.components[0]));

const avatarCommand = utilityModule.commands.find(
  (command) => command.data.name === "avatar",
)!;
const bannerCommand = utilityModule.commands.find(
  (command) => command.data.name === "banner",
)!;

describe("avatar command", () => {
  it("registers short prefix aliases", () => {
    expect(avatarCommand.aliases).toEqual(["av"]);
    expect(bannerCommand.aliases).toEqual(["b"]);
  });

  it("shows the media gallery and link for yourself", async () => {
    const self = makeUser("1", "ReBiz");
    const { interaction, replies } = makeInteraction(self, self);

    await avatarCommand.execute(interaction as any, {} as any);

    const card = replies[0];
    const container = containerOf(card);

    expect(card.flags).toBe(MessageFlags.IsComponentsV2);
    expect(container.components[0].content).toBe("## ReBiz's avatar");
    const gallery = container.components.find(
      (component: any) => component.type === 12,
    );
    expect(gallery.items[0].media.url).toBe(
      "https://cdn.discordapp.com/avatars/1/avatar-hash.png?size=4096",
    );
    const actionRow = container.components.find(
      (component: any) => component.type === 1,
    );
    expect(actionRow.components[0]).toMatchObject({
      label: "Avatar link",
      style: 5,
    });
  });

  it("shows the preview for someone else too", async () => {
    const self = makeUser("1", "ReBiz");
    const target = makeUser("2", "Alice");
    const { interaction, replies } = makeInteraction(self, target);

    await avatarCommand.execute(interaction as any, {} as any);

    const card = replies[0];
    const container = containerOf(card);

    expect(card.flags).toBe(
      MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    );
    const gallery = container.components.find(
      (component: any) => component.type === 12,
    );
    expect(gallery.items[0].media.url).toBe(
      "https://cdn.discordapp.com/avatars/2/avatar-hash.png?size=4096",
    );
    const actionRow = container.components.find(
      (component: any) => component.type === 1,
    );
    expect(actionRow.components[0]).toMatchObject({
      label: "Avatar link",
      style: 5,
    });
  });
});
