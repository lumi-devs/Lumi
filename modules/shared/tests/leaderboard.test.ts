import { Collection } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import {
  buildLeaderboardCard,
  leaderboardPage,
  resolveLeaderboardNames,
} from "../leaderboard.js";

function fakeGuild(options: {
  cached?: Array<{ id: string; tag: string }>;
  fetched?: Array<{ id: string; tag: string }>;
  users?: Array<{ id: string; tag: string }>;
}) {
  const cache = new Collection(
    (options.cached ?? []).map((entry) => [
      entry.id,
      {
        id: entry.id,
        user: { tag: entry.tag },
        roles: { highest: { position: 1 } },
      },
    ]),
  );
  const fetch = vi.fn(async () => {
    const collection = new Collection();
    for (const entry of options.fetched ?? []) {
      collection.set(entry.id, {
        id: entry.id,
        user: { tag: entry.tag },
        roles: { highest: { position: 1 } },
      });
    }
    return collection;
  });
  const findMember = vi.fn(async (id: string) => {
    const entry = (options.users ?? []).find((item) => item.id === id);
    return entry ? { id: entry.id, tag: entry.tag } : null;
  });
  return {
    guild: {
      members: { cache, fetch },
      client: { users: { fetch: findMember } },
    },
    fetch,
    findMember,
  };
}

describe("leaderboard member names", () => {
  it("resolves uncached members with one batched fetch", async () => {
    const { guild, fetch } = fakeGuild({
      cached: [{ id: "1", tag: "cached#0001" }],
      fetched: [
        { id: "2", tag: "second#0002" },
        { id: "3", tag: "third#0003" },
      ],
    });

    const names = await resolveLeaderboardNames(guild as never, ["1", "2", "3"]);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith({ user: ["2", "3"] });
    expect(names.get("1")).toBe("cached#0001");
    expect(names.get("2")).toBe("second#0002");
    expect(names.get("3")).toBe("third#0003");
  });

  it("falls back to users.fetch for members that have left", async () => {
    const { guild, findMember } = fakeGuild({
      fetched: [{ id: "2", tag: "second#0002" }],
      users: [{ id: "9", tag: "gone#0009" }],
    });

    const names = await resolveLeaderboardNames(guild as never, ["2", "9"]);

    expect(findMember).toHaveBeenCalledWith("9");
    expect(names.get("9")).toBe("gone#0009");
  });
});

describe("leaderboard pagination", () => {
  it("clamps the requested page", () => {
    expect(leaderboardPage(0, 25, 10)).toEqual({
      page: 1,
      totalPages: 3,
      offset: 0,
    });
    expect(leaderboardPage(9, 25, 10)).toEqual({
      page: 3,
      totalPages: 3,
      offset: 20,
    });
    expect(leaderboardPage(1, 0, 10)).toEqual({
      page: 1,
      totalPages: 1,
      offset: 0,
    });
  });

  it("renders one pagination row", () => {
    const card = buildLeaderboardCard({
      title: "Board",
      accent: "info",
      lines: ["**#1** user — 10"],
      page: 1,
      totalPages: 2,
      total: 15,
      customIdPrefix: "economy:baltop",
    });
    const container = card.components[0];
    const rows = container?.components.filter(
      (component) => component.data.type === 1,
    );
    expect(rows).toHaveLength(1);
  });
});
