import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddonManager } from "../src/manager.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function fakeRedis(options: { lockHeld?: boolean } = {}) {
  const hash: Record<string, string> = {};
  const hset: Array<{ key: string; fields: Record<string, string> }> = [];
  const set: unknown[][] = [];
  const evalCalls: unknown[][] = [];
  const redis = {
    hgetall: async () => ({ ...hash }),
    hset: async (key: string, fields: Record<string, string>) => {
      Object.assign(hash, fields);
      hset.push({ key, fields });
      return 1;
    },
    set: async (...args: unknown[]) => {
      set.push(args);
      return options.lockHeld ? null : "OK";
    },
    eval: async (...args: unknown[]) => {
      evalCalls.push(args);
      return 1;
    },
  };
  return { redis, hash, hset, set, evalCalls };
}

async function manager(redis: unknown, repos: string[] = []) {
  const root = await mkdtemp(join(tmpdir(), "lumi-autoupdate-"));
  roots.push(root);
  const updateRepo = vi.fn(async (name: string) => ({
    repo: name,
    oldCommit: null,
    newCommit: "abc",
    changed: false,
    updated: [],
    pinned: [],
    failures: [],
  }));
  const instance = new AddonManager({
    prisma: {
      downloaderRepo: {
        findMany: async () => repos.map((name) => ({ name })),
      },
    } as never,
    redis: redis as never,
    runtime: () => ({}) as never,
    root,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return { instance, updateRepo };
}

describe("auto-update state", () => {
  it("returns defaults when nothing is stored", async () => {
    const { redis } = fakeRedis();
    const { instance } = await manager(redis);
    await expect(instance.getAutoUpdate()).resolves.toEqual({
      enabled: false,
      intervalMinutes: 360,
      lastCheckedAt: null,
    });
  });

  it("rejects stored values that do not match the schema", async () => {
    const { redis, hash } = fakeRedis();
    Object.assign(hash, { enabled: "yes", intervalMinutes: "soon" });
    const { instance } = await manager(redis);
    await expect(instance.getAutoUpdate()).resolves.toEqual({
      enabled: false,
      intervalMinutes: 360,
      lastCheckedAt: null,
    });
  });

  it("reads each field from the hash", async () => {
    const { redis, hash } = fakeRedis();
    Object.assign(hash, {
      enabled: "true",
      intervalMinutes: "120",
      lastCheckedAt: "2026-12-08T10:00:00.000Z",
    });
    const { instance } = await manager(redis);
    await expect(instance.getAutoUpdate()).resolves.toEqual({
      enabled: true,
      intervalMinutes: 120,
      lastCheckedAt: "2026-12-08T10:00:00.000Z",
    });
  });

  it("writes only the patched field", async () => {
    const { redis, hash, hset } = fakeRedis();
    Object.assign(hash, { enabled: "true", intervalMinutes: "60" });
    const { instance } = await manager(redis);

    await instance.setAutoUpdate({ intervalMinutes: 720 });

    expect(hset).toEqual([
      { key: "lumi:addons:autoupdate:state", fields: { intervalMinutes: "720" } },
    ]);
    expect(hash.enabled).toBe("true");
  });

  it("rejects an out-of-range interval on write", async () => {
    const { redis } = fakeRedis();
    const { instance } = await manager(redis);
    await expect(instance.setAutoUpdate({ intervalMinutes: 4 })).rejects.toThrow();
    await expect(
      instance.setAutoUpdate({ intervalMinutes: 10_081 }),
    ).rejects.toThrow();
  });

  it("rejects unknown fields on write", async () => {
    const { redis } = fakeRedis();
    const { instance } = await manager(redis);
    await expect(
      instance.setAutoUpdate({ unknown: true } as never),
    ).rejects.toThrow();
  });

  it("does nothing while auto-update is disabled", async () => {
    const { redis, set } = fakeRedis();
    const { instance } = await manager(redis, ["demo"]);
    await expect(instance.autoUpdate()).resolves.toBe(null);
    expect(set).toEqual([]);
  });

  it("skips the run when another replica holds the lock", async () => {
    const { redis, hash, evalCalls } = fakeRedis({ lockHeld: true });
    Object.assign(hash, { enabled: "true", intervalMinutes: "5" });
    const { instance } = await manager(redis, ["demo"]);

    await expect(instance.autoUpdate()).resolves.toBe(null);
    expect(evalCalls).toEqual([]);
  });

  it("takes and releases the lock around a run", async () => {
    const { redis, hash, set, evalCalls } = fakeRedis();
    Object.assign(hash, { enabled: "true", intervalMinutes: "5" });
    const { instance } = await manager(redis, ["demo"]);

    const report = await instance.autoUpdate();

    expect(report).toMatchObject({ checked: 1 });
    expect(set[0]).toEqual([
      "lumi:addons:autoupdate:lock",
      expect.any(String),
      "PX",
      900_000,
      "NX",
    ]);
    expect(evalCalls).toHaveLength(1);
    expect(hash.lastCheckedAt).toBeTruthy();
  });

  it("skips the run while the interval has not elapsed", async () => {
    const { redis, hash, set } = fakeRedis();
    Object.assign(hash, {
      enabled: "true",
      intervalMinutes: "60",
      lastCheckedAt: new Date().toISOString(),
    });
    const { instance } = await manager(redis, ["demo"]);

    await expect(instance.autoUpdate()).resolves.toBe(null);
    expect(set).toHaveLength(1);
  });
});
