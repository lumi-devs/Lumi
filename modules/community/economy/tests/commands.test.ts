import { createMockModuleServices } from "@lumi/module-kit/testing";
import { ApplicationCommandOptionType } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import economyModule from "../index.js";

function optionNames(
  options: readonly { name: string; type?: number }[] | undefined,
  type: ApplicationCommandOptionType,
): string[] {
  return (options ?? [])
    .filter((option) => option.type === type)
    .map((option) => option.name);
}

describe("economy merged command structure", () => {
  it("exports the five consolidated slash commands and keeps components", () => {
    const commandNames = (economyModule.commands ?? []).map(
      (cmd) => cmd.data.name,
    );
    expect(commandNames).toEqual(["bank", "earn", "shop", "lottery", "economy"]);

    const componentPrefixes = (economyModule.components ?? []).map(
      (component) => component.customIdPrefix,
    );
    expect(componentPrefixes).toEqual(["economy:baltop", "economy:buy"]);
  });

  it("defines expected subcommands on /bank, /earn, and /shop", () => {
    const byName = new Map(
      (economyModule.commands ?? []).map((cmd) => [cmd.data.name, cmd]),
    );

    const bankJson = byName.get("bank")?.data.toJSON();
    expect(
      optionNames(bankJson?.options, ApplicationCommandOptionType.Subcommand),
    ).toEqual(["balance", "deposit", "withdraw", "pay", "top"]);

    const earnJson = byName.get("earn")?.data.toJSON();
    expect(
      optionNames(earnJson?.options, ApplicationCommandOptionType.Subcommand),
    ).toEqual(["daily", "weekly", "work"]);

    const shopDef = byName.get("shop");
    expect(shopDef?.requiresAdmin).toBeUndefined();
    const shopJson = shopDef?.data.toJSON();
    expect(
      optionNames(shopJson?.options, ApplicationCommandOptionType.Subcommand),
    ).toEqual(["browse", "buy"]);

    const adminGroup = shopJson?.options?.find(
      (option) =>
        option.type === ApplicationCommandOptionType.SubcommandGroup &&
        option.name === "admin",
    );
    expect(adminGroup).toBeDefined();
    expect(
      optionNames(
        "options" in (adminGroup ?? {})
          ? (adminGroup as { options?: { name: string; type?: number }[] })
              .options
          : undefined,
        ApplicationCommandOptionType.Subcommand,
      ),
    ).toEqual(["add", "edit", "remove", "list", "perks"]);
  });

  it("gates /shop admin behind admin access", async () => {
    const shopDef = (economyModule.commands ?? []).find(
      (cmd) => cmd.data.name === "shop",
    );
    expect(shopDef).toBeDefined();

    const services = createMockModuleServices({
      moduleName: "economy",
      permits: {
        explainPermit: vi.fn(async () => ({ allowed: false })),
      } as never,
    });
    const reply = vi.fn(async (_payload: unknown) => undefined);
    const interaction = {
      guildId: "guild-1",
      guild: { id: "guild-1", ownerId: "owner-1", name: "Guild" },
      channelId: "channel-1",
      user: { id: "user-2" },
      member: { roles: [] },
      memberPermissions: { has: () => false },
      options: {
        getSubcommandGroup: () => "admin",
        getSubcommand: () => "list",
        getString: () => null,
      },
      reply,
    };

    await shopDef?.execute(interaction as never, services);
    expect(reply).toHaveBeenCalledTimes(1);
    const payload = JSON.stringify(reply.mock.calls[0]?.[0]);
    expect(payload).toContain("Missing Permissions");
  });
});
