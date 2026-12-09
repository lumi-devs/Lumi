import { describe, expect, it, vi } from "vitest";
import { runCommandGuards } from "../../src/core/commandGuards.ts";

function inMemoryCache() {
  const store = new Map<string, { value: string; expiresAt: number }>();
  const alive = (key: string) => {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      store.delete(key);
      return null;
    }
    return entry;
  };
  return {
    distributed: true,
    async setNx(key: string, value: string, ttlMs: number) {
      if (alive(key)) return false;
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return true;
    },
    async incr(key: string, ttlMs?: number) {
      const entry = alive(key);
      const next = Number(entry?.value ?? 0) + 1;
      store.set(key, {
        value: String(next),
        expiresAt:
          entry?.expiresAt ?? Date.now() + Math.max(1, ttlMs ?? 60_000),
      });
      return next;
    },
    async getString(key: string) {
      return alive(key)?.value ?? null;
    },
    async incrBy(key: string, amount: number, ttlMs: number) {
      const entry = alive(key);
      const next = Number(entry?.value ?? 0) + amount;
      store.set(key, {
        value: String(next),
        expiresAt: entry?.expiresAt ?? Date.now() + ttlMs,
      });
      return next;
    },
    async del(key: string) {
      store.delete(key);
    },
  };
}

function guardInput(cache: ReturnType<typeof inMemoryCache>) {
  const replyError = vi.fn(async () => undefined);
  return {
    command: {
      module: null,
      data: { name: "test", default_member_permissions: null },
      execute: async () => undefined,
      cooldownSeconds: 60,
      concurrency: 1,
    },
    client: {} as never,
    services: {
      redis: undefined,
      db: { cache },
      permits: {},
      configService: { get: async () => undefined },
      observability: { logger: { warn: vi.fn() } },
    } as never,
    moduleLoader: { isEnabled: () => true },
    guildId: "guild",
    guildOwnerId: "owner",
    userId: "user",
    roleIds: [],
    memberPermissions: null,
    hasMember: true,
    replyError,
  };
}

describe("command cooldowns", () => {
  it("reports how long is left and renders a relative timestamp", async () => {
    const cache = inMemoryCache();
    const input = guardInput(cache);

    const first = await runCommandGuards(input as never);
    expect(first.allowed).toBe(true);
    expect(first.rollbackCooldown).toBeTypeOf("function");
    await first.release?.();

    const second = await runCommandGuards(input as never);
    expect(second.allowed).toBe(false);
    expect(second.retryAfterMs).toBeGreaterThan(0);
    expect(second.retryAfterMs).toBeLessThanOrEqual(60_000);
    expect(input.replyError).toHaveBeenCalledWith(
      "Slow Down",
      expect.stringContaining("<t:"),
    );
  });

  it("rolls back the cooldown so a failed command does not lock the user out", async () => {
    const cache = inMemoryCache();
    const input = guardInput(cache);

    const first = await runCommandGuards(input as never);
    await first.release?.();
    await first.rollbackCooldown?.();

    const retry = await runCommandGuards(input as never);
    expect(retry.allowed).toBe(true);
    await retry.release?.();
  });
});
