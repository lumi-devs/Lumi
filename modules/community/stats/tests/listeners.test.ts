import { describe, expect, it, vi } from "vitest";
import statsModule from "../index.ts";

describe("stats module listeners", () => {
  it("routes stats buttons to the stats interaction handler", async () => {
    const listener = statsModule.listeners.find(
      (entry) => entry.event === "interactionCreate",
    );
    expect(listener).toBeDefined();

    const reply = vi.fn(async () => undefined);
    const interaction = {
      isButton: () => true,
      customId: "stats:refresh:server:overview:7d:100000000000000001:0:1",
      guildId: "guild",
      guild: { id: "guild" },
      user: { id: "100000000000000002" },
      reply,
    };

    await listener!.handler(interaction as never, {} as never);

    expect(reply).toHaveBeenCalledTimes(1);
  });
});
