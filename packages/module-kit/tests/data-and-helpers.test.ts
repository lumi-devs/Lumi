import {
  type Guild,
  type GuildMember,
  PermissionFlagsBits,
  type Role,
} from "discord.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  canManageMember,
  canManageRole,
  createScopedDataStore,
  createTypedStore,
  defineListener,
  hasPermitAccess,
  invalidateTypedConfig,
  isDiscordErrorCode,
  isSnowflake,
  type ModuleServices,
  mapWithConcurrency,
  readTypedConfig,
  requireGuild,
  requireGuildId,
  resolveBotMember,
  resolveGuild,
  resolveManageableRole,
  resolveMember,
  safeFetchImage,
  type UnderlyingDataHelper,
} from "../src/index.js";

function createMemoryHelper(): UnderlyingDataHelper {
  const store = new Map<string, unknown>();
  const keyOf = (g: string, m: string, t: string, k: string) =>
    `${g}\0${m}\0${t}\0${k}`;

  return {
    async get<T>(g: string, m: string, t: string, k: string) {
      return (store.get(keyOf(g, m, t, k)) as T | undefined) ?? null;
    },
    async getMany<T>(g: string, m: string, t: string, keys: readonly string[]) {
      const result: Record<string, T | null> = {};
      for (const k of keys) {
        result[k] = (store.get(keyOf(g, m, t, k)) as T | undefined) ?? null;
      }
      return result;
    },
    async set<T>(g: string, m: string, t: string, k: string, v: T) {
      store.set(keyOf(g, m, t, k), v);
    },
    async delete(g: string, m: string, t: string, k: string) {
      return store.delete(keyOf(g, m, t, k)) ? 1 : 0;
    },
    async incr(
      g: string,
      m: string,
      t: string,
      k: string,
      delta = 1,
      _options?: { ttlMs?: number },
    ) {
      const full = keyOf(g, m, t, k);
      const next =
        ((store.get(full) as number | undefined) ?? 0) + Math.trunc(delta);
      store.set(full, next);
      return next;
    },
    async incrBounded(
      g: string,
      m: string,
      t: string,
      k: string,
      delta: number,
      bounds: { min?: number; max?: number; ttlMs?: number },
    ) {
      const full = keyOf(g, m, t, k);
      const base = (store.get(full) as number | undefined) ?? 0;
      const next = base + Math.trunc(delta);
      if (bounds.min !== undefined && next < bounds.min) {
        return { ok: false, value: base };
      }
      if (bounds.max !== undefined && next > bounds.max) {
        return { ok: false, value: base };
      }
      store.set(full, next);
      return { ok: true, value: next };
    },
    async take<T>(g: string, m: string, t: string, k: string) {
      const full = keyOf(g, m, t, k);
      const val = (store.get(full) as T | undefined) ?? null;
      store.delete(full);
      return val;
    },
    async takeIf<T>(
      g: string,
      m: string,
      t: string,
      k: string,
      predicate: (value: T) => boolean,
    ) {
      const full = keyOf(g, m, t, k);
      if (!store.has(full)) return null;
      const val = store.get(full) as T;
      if (!predicate(val)) return null;
      store.delete(full);
      return val;
    },
    async list<T>(query: {
      guildId?: string;
      moduleName: string;
      targetId?: string;
      prefix?: string;
      limit?: number;
    }) {
      const results: Array<{ key: string; value: T }> = [];
      for (const [rawKey, value] of store) {
        const [g, m, t, k] = rawKey.split("\0") as [
          string,
          string,
          string,
          string,
        ];
        if (query.guildId !== undefined && g !== query.guildId) continue;
        if (m !== query.moduleName) continue;
        if (query.targetId !== undefined && t !== query.targetId) continue;
        if (query.prefix !== undefined && !k.startsWith(query.prefix)) continue;
        results.push({ key: k, value: value as T });
        if (query.limit !== undefined && results.length >= query.limit) break;
      }
      return results;
    },
    async deleteTarget(g: string, m: string, t: string) {
      let count = 0;
      for (const rawKey of [...store.keys()]) {
        const [rg, rm, rt] = rawKey.split("\0");
        if (rg === g && rm === m && rt === t) {
          store.delete(rawKey);
          count += 1;
        }
      }
      return count;
    },
  };
}

describe("ScopedDataStore", () => {
  it("supports channel, role, custom scopes, incr, take, list, clear, and withLock", async () => {
    const store = createScopedDataStore(createMemoryHelper(), "test-mod");

    const ch = store.channel("g1", "c1");
    await ch.set("topic", "general");
    expect(await ch.getOrDefault("missing", "fallback")).toBe("fallback");
    expect(await ch.incr("count", 3)).toBe(3);
    expect(await ch.list("c")).toEqual([{ key: "count", value: 3 }]);
    expect(await ch.take("topic")).toBe("general");
    expect(await ch.get("topic")).toBeNull();
    expect(await ch.clear()).toBe(1);

    const role = store.role("g1", "r1");
    await role.set("color", "blue");
    expect(await role.get("color")).toBe("blue");

    const custom = store.custom("polls", "g1", "p1");
    const locked = await custom.withLock("vote", async () => {
      return custom.incr("yes", 1);
    });
    expect(locked).toBe(1);
  });

  it("supports defineSchema and createTypedStore", async () => {
    const store = createScopedDataStore(createMemoryHelper(), "cfg-mod");
    const defaults = { prefix: "!", maxItems: 5 };
    const typed = store.defineSchema(store.guild("g1"), defaults);

    expect(await typed.get("prefix")).toBe("!");
    await typed.update("maxItems", (n) => n + 2);
    expect(await typed.getAll()).toEqual({ prefix: "!", maxItems: 7 });
    await typed.reset("maxItems");
    expect(await typed.get("maxItems")).toBe(5);

    const direct = createTypedStore(store.guild("g2"), defaults);
    await direct.set("prefix", "?");
    expect(await direct.get("prefix")).toBe("?");
  });

  it("isolates user('global') from global(), prevents custom/lock colon collisions, and serializes incr with ttlMs", async () => {
    const helper = createMemoryHelper();
    const store = createScopedDataStore(helper, "iso-mod");

    await store.user("global").set("k", "user-val");
    await store.global().set("k", "global-val");
    expect(await store.user("global").get("k")).toBe("user-val");
    expect(await store.global().get("k")).toBe("global-val");

    await store.custom("a:b", "c").set("k", 1);
    await store.custom("a", "b:c").set("k", 2);
    expect(await store.custom("a:b", "c").get("k")).toBe(1);
    expect(await store.custom("a", "b:c").get("k")).toBe(2);

    // Concurrent incr with ttlMs must be atomic via withLock
    const slowHelper: UnderlyingDataHelper = {
      ...helper,
      async get<T>(g: string, m: string, t: string, k: string) {
        await new Promise((r) => setTimeout(r, 5));
        return helper.get<T>(g, m, t, k);
      },
    };
    const concurrentStore = createScopedDataStore(slowHelper, "ttl-incr");
    const g = concurrentStore.guild("g1");
    const results = await Promise.all([
      g.incr("hits", 1, { ttlMs: 5_000 }),
      g.incr("hits", 1, { ttlMs: 5_000 }),
      g.incr("hits", 1, { ttlMs: 5_000 }),
    ]);
    expect(results.sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect(await g.get("hits")).toBe(3);
  });

  it("supports getMany, takeIf, and incrBounded with lock-guarded fallbacks", async () => {
    const helper = createMemoryHelper();
    const store = createScopedDataStore(helper, "ext-mod");
    const g = store.guild("g1");

    await g.set("a", 1);
    await g.set("b", 2);
    const many = await g.getMany<number>(["a", "b", "c", "a"]);
    expect(many.get("a")).toBe(1);
    expect(many.get("b")).toBe(2);
    expect(many.get("c")).toBeNull();
    expect(many.size).toBe(3);
    expect((await g.getMany([])).size).toBe(0);

    // takeIf only deletes when predicate matches
    expect(await g.takeIf<number>("a", (v) => v > 5)).toBeNull();
    expect(await g.get("a")).toBe(1);
    expect(await g.takeIf<number>("a", (v) => v === 1)).toBe(1);
    expect(await g.get("a")).toBeNull();
    expect(await g.takeIf<number>("missing", () => true)).toBeNull();

    // incrBounded respects min and max
    expect(await g.incrBounded("quota", 3, { min: 0, max: 5 })).toEqual({
      ok: true,
      value: 3,
    });
    expect(await g.incrBounded("quota", 3, { min: 0, max: 5 })).toEqual({
      ok: false,
      value: 3,
    });
    expect(await g.incrBounded("quota", -4, { min: 0, max: 5 })).toEqual({
      ok: false,
      value: 3,
    });
    expect(await g.incrBounded("quota", -2, { min: 0, max: 5 })).toEqual({
      ok: true,
      value: 1,
    });
  });
});

describe("Module Kit Helpers", () => {
  it("validates snowflakes and requires guild", () => {
    expect(isSnowflake("12345678901234567")).toBe(true);
    expect(isSnowflake("12345")).toBe(false);
    expect(isSnowflake("abc123456789012345")).toBe(false);

    const fakeGuild = { id: "123456789012345678" } as Guild;
    expect(requireGuild({ guild: fakeGuild })).toBe(fakeGuild);
    expect(() => requireGuild({ guild: null }, "No guild")).toThrow("No guild");
    expect(requireGuildId({ guildId: "123456789012345678" })).toBe(
      "123456789012345678",
    );
    expect(() => requireGuildId({ guildId: null })).toThrow();
  });

  it("reads typed config with cache support", async () => {
    let reads = 0;
    const cacheMap = new Map<string, unknown>();
    const services = {
      moduleName: "my-mod",
      moduleConfig: {
        read: async () => {
          reads += 1;
          return { enabled: true };
        },
        save: async () => {},
      },
      cache: {
        getOrLoad: async (
          key: string,
          _ttl: number,
          loader: () => Promise<unknown>,
        ) => {
          if (cacheMap.has(key)) return cacheMap.get(key);
          const loaded = await loader();
          cacheMap.set(key, loaded);
          return loaded;
        },
      },
    } as unknown as ModuleServices;

    const schema = z.object({
      enabled: z.boolean().default(false),
      limit: z.number().default(10),
    });

    expect(await readTypedConfig(services, schema)).toEqual({
      enabled: true,
      limit: 10,
    });
    expect(await readTypedConfig(services, schema)).toEqual({
      enabled: true,
      limit: 10,
    });
    expect(reads).toBe(1);
  });

  it("evaluates permit access respecting enforcePermits", async () => {
    const calls: unknown[] = [];
    const services = {
      client: {},
      config: {
        get: async (_g: string, k: string) => k === "enforcePermits",
      },
      permits: {
        explainPermit: async (opts: unknown) => {
          calls.push(opts);
          return { allowed: true };
        },
      },
    } as unknown as ModuleServices;

    const allowed = await hasPermitAccess(
      services,
      {
        guildId: "g1",
        guild: { ownerId: "o1" },
        channelId: "c1",
        user: { id: "u1" },
        member: { roles: ["r1", "r2"] },
      },
      "mod.use",
    );

    expect(allowed).toBe(true);
    expect(calls[0]).toMatchObject({
      guildId: "g1",
      userId: "u1",
      roleIds: ["r1", "r2"],
      permitNode: "mod.use",
      managerBypass: false,
    });
  });

  it("checks role manageability", () => {
    const makeRole = (id: string, managed = false) =>
      ({
        id,
        managed,
      }) as Role;

    const guild = {
      id: "g1",
      ownerId: "owner",
      members: {
        me: {
          id: "bot",
          permissions: {
            has: (perm: bigint) => perm === PermissionFlagsBits.ManageRoles,
          },
          roles: {
            highest: {
              comparePositionTo: (r: Role) => (r.id === "high" ? -1 : 1),
            },
          },
        },
      },
    } as unknown as Guild;

    expect(canManageRole(guild, makeRole("g1")).ok).toBe(false);
    expect(canManageRole(guild, makeRole("r1", true)).ok).toBe(false);
    expect(canManageRole(guild, makeRole("high")).ok).toBe(false);
    expect(canManageRole(guild, makeRole("low")).ok).toBe(true);
  });

  it("blocks SSRF targets in safeFetchImage", async () => {
    await expect(safeFetchImage("file:///etc/passwd")).rejects.toThrow();
    await expect(safeFetchImage("http://localhost/img.png")).rejects.toThrow();
    await expect(safeFetchImage("http://127.0.0.1/img.png")).rejects.toThrow();
    await expect(
      safeFetchImage("http://169.254.169.254/latest/meta-data/"),
    ).rejects.toThrow();
    await expect(safeFetchImage("http://10.0.0.1/img.png")).rejects.toThrow();
    await expect(safeFetchImage("http://[::1]/img.png")).rejects.toThrow();
    await expect(
      safeFetchImage("http://[::ffff:127.0.0.1]/img.png"),
    ).rejects.toThrow();
    await expect(
      safeFetchImage("http://[::127.0.0.1]/img.png"),
    ).rejects.toThrow();
    await expect(
      safeFetchImage("http://[::8.8.8.8]/img.png"),
    ).rejects.toThrow();
    await expect(
      safeFetchImage("http://[::ffff:0:127.0.0.1]/img.png"),
    ).rejects.toThrow();
    await expect(
      safeFetchImage("http://[64:ff9b::127.0.0.1]/img.png"),
    ).rejects.toThrow();
    await expect(
      safeFetchImage("http://[2002:7f00:1::]/img.png"),
    ).rejects.toThrow();
    await expect(safeFetchImage("http://localhost./img.png")).rejects.toThrow();
    await expect(
      safeFetchImage("http://metadata.google.internal./computeMetadata/v1/"),
    ).rejects.toThrow();
  });

  it("supports readTypedConfig fallback, ttlMs, and invalidateTypedConfig", async () => {
    let reads = 0;
    let shouldFail = false;
    const warnings: unknown[] = [];
    const cacheMap = new Map<string, unknown>();
    const services = {
      moduleName: "cfg-mod",
      moduleConfig: {
        read: async () => {
          reads += 1;
          if (shouldFail) throw new Error("db down");
          return { enabled: true };
        },
        save: async () => {},
      },
      cache: {
        getOrLoad: async (
          key: string,
          _ttl: number,
          loader: () => Promise<unknown>,
        ) => {
          if (cacheMap.has(key)) return cacheMap.get(key);
          const loaded = await loader();
          cacheMap.set(key, loaded);
          return loaded;
        },
        delete: async (...keys: string[]) => {
          for (const k of keys) cacheMap.delete(k);
        },
      },
      observability: {
        logger: {
          warn: (...args: unknown[]) => warnings.push(args),
        },
      },
    } as unknown as ModuleServices;

    const schema = z.object({
      enabled: z.boolean().default(false),
    });

    expect(
      await readTypedConfig(services, schema, "main", "g1", { ttlMs: 1_000 }),
    ).toEqual({ enabled: true });
    expect(reads).toBe(1);

    await invalidateTypedConfig(services, "main", "g1");
    shouldFail = true;

    const fallback = await readTypedConfig(services, schema, "main", "g1", {
      fallback: { enabled: false },
    });
    expect(fallback).toEqual({ enabled: false });
    expect(warnings.length).toBe(1);

    await expect(
      readTypedConfig(services, schema, "main", "g1"),
    ).rejects.toThrow("db down");
  });

  it("resolves guilds, members, bot member, and checks member/role manageability", async () => {
    const botMember = {
      id: "bot",
      permissions: {
        has: (perm: bigint) => perm === PermissionFlagsBits.ManageRoles,
      },
      roles: {
        highest: {
          position: 10,
          comparePositionTo: (r: Role) => (r.id === "high" ? -1 : 1),
        },
      },
    } as unknown as GuildMember;

    const fetchedMember = {
      id: "u2",
      user: { bot: false },
      roles: { highest: { position: 5 } },
    } as unknown as GuildMember;

    const botTarget = {
      id: "u3",
      user: { bot: true },
      roles: { highest: { position: 1 } },
    } as unknown as GuildMember;

    const ownerTarget = {
      id: "owner",
      user: { bot: false },
      roles: { highest: { position: 1 } },
    } as unknown as GuildMember;

    const highTarget = {
      id: "u4",
      user: { bot: false },
      roles: { highest: { position: 10 } },
    } as unknown as GuildMember;

    const guild = {
      id: "g1",
      ownerId: "owner",
      members: {
        me: null,
        cache: new Map<string, GuildMember>(),
        fetch: async (id: string) => (id === "u2" ? fetchedMember : null),
        fetchMe: async () => botMember,
      },
      roles: {
        cache: new Map<string, Role>(),
        fetch: async (id: string) =>
          id === "low" || id === "high"
            ? ({ id, managed: false } as Role)
            : null,
      },
    } as unknown as Guild;

    const services = {
      client: {
        guilds: {
          cache: new Map<string, Guild>(),
          fetch: async (id: string) => (id === "g1" ? guild : null),
        },
      },
    } as unknown as ModuleServices;

    expect(await resolveGuild(services, "g1")).toBe(guild);
    expect(await resolveGuild(services, "missing")).toBeNull();
    expect(await resolveMember(guild, "u2")).toBe(fetchedMember);
    expect(await resolveMember(guild, "missing")).toBeNull();
    expect(await resolveBotMember(guild)).toBe(botMember);

    expect(canManageMember(guild, fetchedMember, botMember).ok).toBe(true);
    expect(canManageMember(guild, botTarget, botMember).ok).toBe(false);
    expect(canManageMember(guild, ownerTarget, botMember).ok).toBe(false);
    expect(canManageMember(guild, highTarget, botMember).ok).toBe(false);
    expect(canManageMember(guild, fetchedMember, null).ok).toBe(false);

    expect(await resolveManageableRole(guild, "low")).toMatchObject({
      ok: true,
      role: { id: "low" },
    });
    expect(await resolveManageableRole(guild, "high")).toMatchObject({
      ok: false,
    });
    expect(await resolveManageableRole(guild, "missing")).toEqual({
      ok: false,
      role: null,
      reason: "Role not found.",
    });
  });

  it("matches Discord error codes, maps with concurrency, and defines typed listeners", async () => {
    expect(isDiscordErrorCode({ code: 50013 }, 10008, 50013)).toBe(true);
    expect(isDiscordErrorCode({ rawError: { code: 10008 } }, 10008)).toBe(true);
    expect(isDiscordErrorCode({ code: 50001 }, 10008)).toBe(false);
    expect(isDiscordErrorCode(null, 10008)).toBe(false);

    let active = 0;
    let maxActive = 0;
    const out = await mapWithConcurrency(
      [10, 20, 30, 40, 50],
      2,
      async (v, i) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        return `${i}:${v * 2}`;
      },
    );
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(out).toEqual(["0:20", "1:40", "2:60", "3:80", "4:100"]);
    expect(await mapWithConcurrency([], 3, async () => 1)).toEqual([]);

    const listener = defineListener({
      event: "messageCreate",
      once: true,
      async handler(message, _services) {
        expect(typeof message.id).toBe("string");
      },
    });
    expect(listener.event).toBe("messageCreate");
    expect(listener.once).toBe(true);
  });
});
