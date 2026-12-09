import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it } from "vitest";
import { claimCooldown, withKeyLock, withTryKeyLock } from "../src/index.js";

describe("createMockModuleServices", () => {
  it("provides working in-memory moduleData with all lifecycle and atomic methods", async () => {
    const services = createMockModuleServices({ moduleName: "mock-mod" });
    const md = services.db.moduleData;

    await md.set("g1", "mock-mod", "u1", "score", 10);
    expect(await md.get<number>("g1", "mock-mod", "u1", "score")).toBe(10);
    expect(await md.incr("g1", "mock-mod", "u1", "score", 5)).toBe(15);
    expect(await md.delete("g1", "mock-mod", "u1", "score")).toBe(1);
    expect(await md.get("g1", "mock-mod", "u1", "score")).toBeNull();

    const guild = services.data!.guild("g1");
    await guild.set("a", 1);
    await guild.set("b", 2);
    const many = await guild.getMany<number>(["a", "b", "missing"]);
    expect(many.get("a")).toBe(1);
    expect(many.get("b")).toBe(2);
    expect(many.get("missing")).toBeNull();

    expect(await guild.incrBounded("hp", 5, { min: 0, max: 10 })).toEqual({
      ok: true,
      value: 5,
    });
    expect(await guild.incrBounded("hp", 8, { min: 0, max: 10 })).toEqual({
      ok: false,
      value: 5,
    });

    expect(await guild.takeIf<number>("a", (v) => v === 2)).toBeNull();
    expect(await guild.takeIf<number>("a", (v) => v === 1)).toBe(1);
    expect(await guild.take("b")).toBe(2);

    await md.set("g1", "mock-mod", "user:u1", "k1", "v1");
    await md.set("g1", "mock-mod", "u1", "k2", "v2");
    await md.set("g2", "mock-mod", "u1", "k3", "v3");
    expect((await md.list({ moduleName: "mock-mod" })).rows).toHaveLength(4);
    expect(await md.deleteForGuildUser("g1", "mock-mod", "u1")).toBe(2);
    expect(await md.deleteForUser("mock-mod", "u1")).toBe(1);
    expect(await md.deleteTarget("g1", "mock-mod", "guild")).toBe(1);

    await md.set("g1", "mock-mod", "guild", "x", 1);
    expect(await md.deleteModule("g1", "mock-mod")).toBe(1);
  });

  it("provides working cache, helpers.cache, moduleConfig, modules, logger, and client", async () => {
    const services = createMockModuleServices({
      modules: { isEnabled: (_g, name) => name === "enabled-mod" },
    });

    await services.cache!.set("k1", "v1", 5_000);
    expect(
      await services.cache!.getOrLoad(
        "k1",
        5_000,
        async () => "loaded-from-source",
      ),
    ).toBe("v1");
    expect(
      await services.cache!.getOrLoad("k2", 5_000, async () => "loaded"),
    ).toBe("loaded");
    await services.cache!.delete("k1");
    expect(
      await services.cache!.getOrLoad("k1", 5_000, async () => null),
    ).toBeNull();

    const hc = services.db.cache;
    expect(await hc.setNx("nx", "1", 5_000)).toBe(true);
    expect(await hc.setNx("nx", "2", 5_000)).toBe(false);
    expect(await hc.getString("nx")).toBe("1");
    await hc.setString("str", "hello");
    expect(await hc.getString("str")).toBe("hello");
    await hc.set("obj", { ok: true });
    expect(await hc.get<{ ok: boolean }>("obj")).toEqual({ ok: true });
    await hc.del("obj");
    expect(await hc.get("obj")).toBeNull();

    const release = await hc.takeLock("lk", 5_000);
    expect(release).not.toBeNull();
    expect(await hc.takeLock("lk", 5_000)).toBeNull();
    await release?.();
    expect(await hc.takeLock("lk", 5_000)).not.toBeNull();

    await services.moduleConfig.save("g1", "prefix", "!");
    expect(await services.moduleConfig.read("g1", "prefix")).toBe("!");
    expect(services.modules.isEnabled("g1", "enabled-mod")).toBe(true);
    expect(services.modules.isEnabled("g1", "other")).toBe(false);
    expect(services.client.isReady()).toBe(true);
    services.observability.logger.info("test log");

    const lockRes = await withTryKeyLock(
      services,
      "test-lock",
      1_000,
      async () => claimCooldown(services, "test-cd", 1_000),
    );
    expect(lockRes.acquired).toBe(true);
    if (lockRes.acquired) {
      expect(lockRes.result.ok).toBe(true);
    }
  });

  it("implements the distributed lock interface in memory", async () => {
    const services = createMockModuleServices({ moduleName: "mock-lock" });

    const release = await services.locks.takeLock("lock:key", 5_000);
    expect(release).not.toBeNull();
    await expect(
      services.locks.takeLock("lock:key", 5_000),
    ).resolves.toBeNull();
    await release?.();
    await expect(
      services.locks.takeLock("lock:key", 5_000),
    ).resolves.not.toBeNull();

    expect(await services.locks.setNx("cd:key", "1", 5_000)).toBe(true);
    expect(await services.locks.setNx("cd:key", "2", 5_000)).toBe(false);
    expect(await services.locks.getString("cd:key")).toBe("1");

    await services.db.cache.setNx("shared:key", "x", 5_000);
    await expect(services.locks.getString("shared:key")).resolves.toBe("x");

    const held = await services.locks.takeLock("busy", 5_000);
    await expect(
      withKeyLock(services, "busy", async () => "ran", {
        deadlineMs: 5,
        pollMs: 1,
      }),
    ).rejects.toThrow('Failed to acquire distributed lock for "busy"');
    await held?.();
  });
});
