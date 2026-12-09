import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it } from "vitest";
import {
  excludeBotEntries,
  loadLeaderboardPage,
  paginateLeaderboard,
} from "../leaderboard.js";

describe("economy leaderboard", () => {
  it("paginates entries without exceeding the page size", () => {
    const entries = Array.from({ length: 25 }, (_, index) => ({
      userId: `user-${index}`,
      balance: BigInt(1000 - index),
    }));

    const second = paginateLeaderboard(entries, 2, 10);
    expect(second).toMatchObject({ page: 2, totalPages: 3, offset: 10 });
    expect(second.rows).toHaveLength(10);
    expect(second.rows[0]?.userId).toBe("user-10");

    const last = paginateLeaderboard(entries, 99, 10);
    expect(last).toMatchObject({ page: 3, totalPages: 3, offset: 20 });
    expect(last.rows).toHaveLength(5);
  });

  it("excludes bot accounts before paginating", () => {
    const entries = [
      { userId: "bot-1", balance: 500n },
      { userId: "user-1", balance: 400n },
      { userId: "bot-2", balance: 300n },
      { userId: "user-2", balance: 200n },
    ];
    const bots = new Set(["bot-1", "bot-2"]);

    const page = paginateLeaderboard(
      excludeBotEntries(entries, (userId) => bots.has(userId)),
      1,
      2,
    );
    expect(page.rows.map((row) => row.userId)).toEqual(["user-1", "user-2"]);
  });

  it("filters bots from the fetched page and caches serializable rows", async () => {
    const leaderboard = async () => [
      { userId: "bot-1", balance: 500n },
      { userId: "user-1", balance: 400n },
      { userId: "user-2", balance: 300n },
    ];
    const services = createMockModuleServices({
      moduleName: "economy",
      db: {
        economy: {
          count: async () => 3,
          leaderboard,
        } as never,
      },
    });
    const guild = {
      id: "guild-1",
      name: "Guild",
      members: {
        cache: new Map([
          ["bot-1", { user: { bot: true } }],
          ["user-1", { user: { bot: false } }],
          ["user-2", { user: { bot: false } }],
        ]),
      },
    };

    const page = await loadLeaderboardPage(services, guild as never, 1);
    expect(page.rows.map((row) => row.userId)).toEqual(["user-1", "user-2"]);
    expect(page.total).toBe(3);
    expect(page.rows[0]?.balance).toBe(400n);
  });
});
