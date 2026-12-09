import { describe, expect, it } from "vitest";
import { type SnipeEntryInput, SnipeStore } from "../store.js";

const author = { id: "user-1", bot: false };

function input(
  messageId: string,
  overrides: Partial<SnipeEntryInput> = {},
): SnipeEntryInput {
  return {
    messageId,
    guildId: "guild-1",
    channelId: "channel-1",
    author,
    content: `content ${messageId}`,
    createdAt: 1_000,
    ...overrides,
  };
}

const query = {
  index: 1,
  maxAgeMs: 60_000,
  maxEntries: 10,
};

describe("snipe store", () => {
  it("evicts the oldest entry when the per-channel ring buffer is full", () => {
    const store = new SnipeStore({ perChannelLimit: 3 });

    for (const id of ["m1", "m2", "m3", "m4"]) {
      store.recordDelete(input(id));
    }

    const newest = store.get("guild-1", "channel-1", "delete", query);
    expect(newest.total).toBe(3);
    expect(newest.entry?.messageId).toBe("m4");

    const oldest = store.get("guild-1", "channel-1", "delete", {
      ...query,
      index: 3,
    });
    expect(oldest.entry?.messageId).toBe("m2");

    const gone = store.get("guild-1", "channel-1", "delete", {
      ...query,
      index: 4,
    });
    expect(gone.entry).toBeNull();
    expect(gone.total).toBe(3);
  });

  it("expires entries after the cache ttl", () => {
    let clock = 1_000;
    const store = new SnipeStore({ ttlMs: 1_000, now: () => clock });
    store.recordDelete(input("m1"));

    const live = store.get("guild-1", "channel-1", "delete", {
      ...query,
      now: 1_900,
      maxAgeMs: 60_000,
    });
    expect(live.entry?.messageId).toBe("m1");

    clock = 2_100;
    const expired = store.get("guild-1", "channel-1", "delete", {
      ...query,
      now: 2_100,
      maxAgeMs: 60_000,
    });
    expect(expired.entry).toBeNull();
    expect(expired.total).toBe(0);
  });

  it("honours the configured age window even before the store ttl", () => {
    const store = new SnipeStore({ now: () => 1_000 });
    store.recordDelete(input("m1"));

    expect(
      store.get("guild-1", "channel-1", "delete", {
        ...query,
        now: 1_100,
        maxAgeMs: 100,
      }).entry?.messageId,
    ).toBe("m1");

    expect(
      store.get("guild-1", "channel-1", "delete", {
        ...query,
        now: 1_101,
        maxAgeMs: 100,
      }).total,
    ).toBe(0);
  });

  it("selects entries by newest-first index", () => {
    const store = new SnipeStore();
    for (const id of ["m1", "m2", "m3"]) store.recordDelete(input(id));

    expect(
      store.get("guild-1", "channel-1", "delete", { ...query, index: 1 }).entry
        ?.messageId,
    ).toBe("m3");
    expect(
      store.get("guild-1", "channel-1", "delete", { ...query, index: 2 }).entry
        ?.messageId,
    ).toBe("m2");
    expect(
      store.get("guild-1", "channel-1", "delete", { ...query, index: 3 }).entry
        ?.messageId,
    ).toBe("m1");
  });

  it("keeps deletes and edits in separate buffers", () => {
    const store = new SnipeStore();
    store.recordDelete(input("deleted"));
    store.recordEdit(input("edited", { afterContent: "new content" }));

    expect(store.get("guild-1", "channel-1", "delete", query).total).toBe(1);
    expect(store.get("guild-1", "channel-1", "delete", query).entry?.messageId).toBe(
      "deleted",
    );
    expect(store.get("guild-1", "channel-1", "edit", query).total).toBe(1);
    expect(store.get("guild-1", "channel-1", "edit", query).entry?.kind).toBe(
      "edit",
    );
  });

  it("replaces the previous entry when the same message is edited again", () => {
    const store = new SnipeStore();
    store.recordEdit(
      input("m1", { content: "first before", afterContent: "first after" }),
    );
    store.recordEdit(
      input("m1", { content: "second before", afterContent: "second after" }),
    );

    const lookup = store.get("guild-1", "channel-1", "edit", query);
    expect(lookup.total).toBe(1);
    expect(lookup.entry?.content).toBe("second before");
    expect(lookup.entry?.afterContent).toBe("second after");
  });

  it("evicts the least recently used channel", () => {
    const store = new SnipeStore({ channelLimit: 2 });
    store.recordDelete(input("a", { channelId: "channel-a" }));
    store.recordDelete(input("b", { channelId: "channel-b" }));
    store.recordDelete(input("c", { channelId: "channel-c" }));

    expect(store.size()).toBe(2);
    expect(
      store.get("guild-1", "channel-a", "delete", query).total,
    ).toBe(0);
    expect(
      store.get("guild-1", "channel-c", "delete", query).entry?.messageId,
    ).toBe("c");
  });

  it("deduplicates repeated delete events for the same message", () => {
    const store = new SnipeStore();
    store.recordDelete(input("m1"));
    store.recordDelete(input("m1"));

    expect(store.get("guild-1", "channel-1", "delete", query).total).toBe(1);
  });
});
