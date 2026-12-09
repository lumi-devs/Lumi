import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { CardReply } from "@lumi/ui";
import { describe, expect, it, vi } from "vitest";
import { isGuildOnThisProcess } from "../../../shared/guards.js";
import { LogRuntime } from "../runtime.js";

const card: CardReply = { components: [] };

function harness(
  options: {
    channel?: unknown;
    hasPermission?: boolean;
    fetchThrows?: boolean;
  } = {},
) {
  const warn = vi.fn();
  const send = vi.fn(async () => undefined);
  const channel = options.channel ?? {
    id: "channel-1",
    guildId: "guild-1",
    isTextBased: () => true,
    guild: { members: { me: { id: "bot-1" } } },
    permissionsFor: () => ({
      has: () => options.hasPermission ?? true,
    }),
    send,
  };

  const services = createMockModuleServices({
    moduleName: "logs",
    observability: { logger: { warn } },
  });
  const client = services.client as unknown as {
    channels: {
      cache: Map<string, unknown>;
      fetch: (id: string) => Promise<unknown>;
    };
  };
  client.channels = {
    cache: new Map([["channel-1", channel]]),
    fetch: async () => {
      if (options.fetchThrows) throw new Error("Unknown Channel");
      return channel;
    },
  };
  return { services, send, warn };
}

describe("log runtime dedupe", () => {
  it("claims a key once inside the ttl window", () => {
    const runtime = new LogRuntime({ dedupeTtlMs: 1000 });
    expect(runtime.claim("key", 1000)).toBe(true);
    expect(runtime.claim("key", 1500)).toBe(false);
    expect(runtime.claim("key", 2000)).toBe(true);
  });

  it("keeps the dedupe map bounded", () => {
    const runtime = new LogRuntime({ dedupeMaxEntries: 2 });
    expect(runtime.claim("a", 1000)).toBe(true);
    expect(runtime.claim("b", 1000)).toBe(true);
    expect(runtime.claim("c", 1000)).toBe(true);
    expect(runtime.claim("a", 1000)).toBe(true);
  });

  it("records many keys for a bulk delete", () => {
    const runtime = new LogRuntime();
    runtime.claimMany(["a", "b", "c"], 1000);
    expect(runtime.claim("a", 1000)).toBe(false);
    expect(runtime.claim("b", 1000)).toBe(false);
    expect(runtime.claim("d", 1000)).toBe(true);
  });

  it("clears state on reset", () => {
    const runtime = new LogRuntime();
    runtime.claim("key");
    runtime.reset();
    expect(runtime.claim("key")).toBe(true);
  });
});

describe("log runtime delivery", () => {
  it("sends to a readable channel", async () => {
    const runtime = new LogRuntime();
    const { services, send, warn } = harness();
    expect(await runtime.send(services, "guild-1", "channel-1", card)).toBe(
      true,
    );
    expect(send).toHaveBeenCalledWith(card);
    expect(warn).not.toHaveBeenCalled();
  });

  it("disables a missing channel with one warning", async () => {
    const runtime = new LogRuntime();
    const { services, send, warn } = harness({ fetchThrows: true });
    const client = services.client as unknown as {
      channels: { cache: Map<string, unknown>; fetch: () => Promise<unknown> };
    };
    client.channels.cache.clear();

    expect(await runtime.send(services, "guild-1", "channel-1", card)).toBe(
      false,
    );
    expect(await runtime.send(services, "guild-1", "channel-1", card)).toBe(
      false,
    );

    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "[logging] disabled log route until it is readable",
      expect.objectContaining({ reason: "channel missing" }),
    );
    expect(runtime.isRouteDisabled("guild-1", "channel-1")).toBe(true);
  });

  it("disables a channel without Send Messages", async () => {
    const runtime = new LogRuntime();
    const { services, send, warn } = harness({ hasPermission: false });
    expect(await runtime.send(services, "guild-1", "channel-1", card)).toBe(
      false,
    );
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[logging] disabled log route until it is readable",
      expect.objectContaining({
        reason: "missing View Channel or Send Messages",
      }),
    );
  });

  it("rejects a non-text channel", async () => {
    const runtime = new LogRuntime();
    const { services, send, warn } = harness({
      channel: {
        id: "channel-1",
        isTextBased: () => false,
        guild: { members: { me: {} } },
        permissionsFor: () => ({ has: () => true }),
        send: async () => undefined,
      },
    });
    expect(await runtime.send(services, "guild-1", "channel-1", card)).toBe(
      false,
    );
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("rechecks a disabled route after the retry window", async () => {
    const runtime = new LogRuntime({ routeRetryMs: 1000 });
    const { services } = harness({ hasPermission: false });
    await runtime.send(services, "guild-1", "channel-1", card);
    expect(runtime.isRouteDisabled("guild-1", "channel-1")).toBe(true);
    expect(
      runtime.isRouteDisabled("guild-1", "channel-1", Date.now() + 2000),
    ).toBe(false);
  });

  it("guards shard ownership", () => {
    const client = { shard: { ids: [0, 1] } } as never;
    expect(isGuildOnThisProcess(client, { shardId: 1 })).toBe(true);
    expect(isGuildOnThisProcess(client, { shardId: 2 })).toBe(false);
    expect(isGuildOnThisProcess({ shard: null } as never, { shardId: 2 })).toBe(
      true,
    );
  });
});
