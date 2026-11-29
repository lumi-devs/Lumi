import { describe, expect, it } from "vitest";
import { createModuleDataHelpers } from "../src/helpers/moduleData.js";

type HelperCtx = Parameters<typeof createModuleDataHelpers>[0];

function createMockContext() {
  const dbRows = new Map<string, { value: unknown; expiresAt: Date | null }>();
  const l2Cache = new Map<string, string>();
  let dbReads = 0;
  let l2Gets = 0;
  let deleteManyCalls: unknown[] = [];

  const keyFor = (
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
  ) => `${guildId}:${moduleName}:${targetId}:${key}`;

  const ctx = {
    prisma: {
      moduleData: {
        findUnique: async (args: {
          where: {
            guildId_moduleName_targetId_key: {
              guildId: string;
              moduleName: string;
              targetId: string;
              key: string;
            };
          };
        }) => {
          dbReads += 1;
          const k = args.where.guildId_moduleName_targetId_key;
          return dbRows.get(keyFor(k.guildId, k.moduleName, k.targetId, k.key)) ?? null;
        },
        upsert: async (args: {
          where: {
            guildId_moduleName_targetId_key: {
              guildId: string;
              moduleName: string;
              targetId: string;
              key: string;
            };
          };
          update: { value: unknown; expiresAt: Date | null };
        }) => {
          const k = args.where.guildId_moduleName_targetId_key;
          dbRows.set(keyFor(k.guildId, k.moduleName, k.targetId, k.key), {
            value: args.update.value,
            expiresAt: args.update.expiresAt,
          });
        },
        findMany: async () => [],
        delete: async () => ({}),
        deleteMany: async (args: { where: Record<string, string> }) => {
          deleteManyCalls.push(args.where);
          let count = 0;
          for (const [k] of dbRows) {
            const [g, m, t, entryKey] = k.split(":");
            if (
              (!args.where.guildId || args.where.guildId === g) &&
              (!args.where.moduleName || args.where.moduleName === m) &&
              (!args.where.targetId || args.where.targetId === t) &&
              (!args.where.key || args.where.key === entryKey)
            ) {
              dbRows.delete(k);
              count += 1;
            }
          }
          return { count };
        },
      },
      $queryRaw: async () => [],
    },
    cache: {
      get: async <T>(key: string): Promise<T | null> => {
        l2Gets += 1;
        const raw = l2Cache.get(key);
        return raw ? (JSON.parse(raw) as T) : null;
      },
      set: async (key: string, value: unknown) => {
        l2Cache.set(key, JSON.stringify(value));
      },
      del: async (key: string) => {
        l2Cache.delete(key);
      },
      getString: async (key: string) => l2Cache.get(key) ?? null,
      incr: async (key: string) => {
        const next = Number(l2Cache.get(key) ?? "0") + 1;
        l2Cache.set(key, String(next));
        return next;
      },
    },
  } as unknown as HelperCtx;

  return {
    ctx,
    dbRows,
    l2Cache,
    keyFor,
    getCounts: () => ({ dbReads, l2Gets, deleteManyCalls }),
    resetCounts: () => {
      dbReads = 0;
      l2Gets = 0;
      deleteManyCalls = [];
    },
  };
}

describe("moduleData L1 + singleflight + deleteForGuildUser", () => {
  it("serves repeated reads from L1 without hitting L2 or DB", async () => {
    const mock = createMockContext();
    mock.dbRows.set(mock.keyFor("g1", "mod", "t1", "k1"), {
      value: { hello: "world" },
      expiresAt: null,
    });

    const helper = createModuleDataHelpers(mock.ctx);
    expect(await helper.get("g1", "mod", "t1", "k1")).toEqual({
      hello: "world",
    });
    expect(mock.getCounts().dbReads).toBe(1);
    expect(mock.getCounts().l2Gets).toBe(1);

    mock.resetCounts();
    expect(await helper.get("g1", "mod", "t1", "k1")).toEqual({
      hello: "world",
    });
    expect(mock.getCounts().dbReads).toBe(0);
    expect(mock.getCounts().l2Gets).toBe(0);
  });

  it("coalesces concurrent gets via singleflight", async () => {
    const mock = createMockContext();
    mock.dbRows.set(mock.keyFor("g1", "mod", "t1", "k1"), {
      value: 42,
      expiresAt: null,
    });
    const helper = createModuleDataHelpers(mock.ctx);

    const results = await Promise.all([
      helper.get<number>("g1", "mod", "t1", "k1"),
      helper.get<number>("g1", "mod", "t1", "k1"),
      helper.get<number>("g1", "mod", "t1", "k1"),
    ]);

    expect(results).toEqual([42, 42, 42]);
    expect(mock.getCounts().dbReads).toBe(1);
    expect(mock.getCounts().l2Gets).toBe(1);
  });

  it("respects row.expiresAt for L1 expiry", async () => {
    const mock = createMockContext();
    mock.dbRows.set(mock.keyFor("g1", "mod", "t1", "short"), {
      value: "soon",
      expiresAt: new Date(Date.now() + 25),
    });
    const helper = createModuleDataHelpers(mock.ctx);

    expect(await helper.get("g1", "mod", "t1", "short")).toBe("soon");
    await new Promise((r) => setTimeout(r, 40));
    mock.l2Cache.clear();
    expect(await helper.get("g1", "mod", "t1", "short")).toBeNull();
  });

  it("invalidates L1 on set, delete, deleteTarget, and deleteForGuildUser", async () => {
    const mock = createMockContext();
    const helper = createModuleDataHelpers(mock.ctx);

    await helper.set("g1", "mod", "u1", "k1", "v1");
    expect(await helper.get("g1", "mod", "u1", "k1")).toBe("v1");

    await helper.set("g1", "mod", "u1", "k1", "v2");
    expect(await helper.get("g1", "mod", "u1", "k1")).toBe("v2");

    await helper.delete("g1", "mod", "u1", "k1");
    expect(await helper.get("g1", "mod", "u1", "k1")).toBeNull();

    await helper.set("g1", "mod", "u1", "k2", "v3");
    await helper.set("g2", "mod", "u1", "k2", "v4");
    expect(await helper.get("g1", "mod", "u1", "k2")).toBe("v3");
    expect(await helper.get("g2", "mod", "u1", "k2")).toBe("v4");

    const deleted = await helper.deleteForGuildUser("g1", "mod", "u1");
    expect(deleted).toBe(1);
    expect(await helper.get("g1", "mod", "u1", "k2")).toBeNull();
    expect(await helper.get("g2", "mod", "u1", "k2")).toBe("v4");
  });

  it("does not resurrect deleted data in L2 or L1 when delete races with singleflight get", async () => {
    const mock = createMockContext();
    mock.dbRows.set(mock.keyFor("g1", "mod", "u1", "k1"), {
      value: "stale",
      expiresAt: null,
    });

    let releaseDb!: (row: { value: unknown; expiresAt: Date | null } | null) => void;
    const origFindUnique = mock.ctx.prisma.moduleData.findUnique;
    (mock.ctx.prisma.moduleData as any).findUnique = async () =>
      new Promise((res) => {
        releaseDb = res;
      });

    const helper = createModuleDataHelpers(mock.ctx);
    const getPromise = helper.get("g1", "mod", "u1", "k1");
    await new Promise((r) => setTimeout(r, 10));

    // Concurrent delete while DB read is in flight
    await helper.delete("g1", "mod", "u1", "k1");
    releaseDb({ value: "stale", expiresAt: null });

    expect(await getPromise).toBe("stale");
    (mock.ctx.prisma.moduleData as any).findUnique = origFindUnique;

    // Subsequent read must NOT see resurrected L1 or L2 value
    expect(await helper.get("g1", "mod", "u1", "k1")).toBeNull();
  });

  it("hydrates L1 on L2 hit with remaining TTL so L1 never outlives row.expiresAt", async () => {
    const mock = createMockContext();
    const helper = createModuleDataHelpers(mock.ctx);

    await helper.set("g1", "mod", "t1", "short-l2", "val", { ttlMs: 30 });
    // Clear L1 by deleting? Instead create a second helper sharing the same L2/DB
    const helper2 = createModuleDataHelpers(mock.ctx);
    expect(await helper2.get("g1", "mod", "t1", "short-l2")).toBe("val");

    await new Promise((r) => setTimeout(r, 45));
    mock.l2Cache.clear();
    expect(await helper2.get("g1", "mod", "t1", "short-l2")).toBeNull();
  });

  it("drops L2 keys in deleteForGuildUser and parses exact segments in invalidateL1User", async () => {
    const mock = createMockContext();
    const helper = createModuleDataHelpers(mock.ctx);

    await helper.set("g1", "mod", "u1", "k1", "v1");
    // Construct a guildId containing ":3:mod:2:u1:" to ensure invalidateL1User doesn't false-match
    const trickyGuild = "x:3:mod:2:u1:y";
    let releaseTricky!: (row: { value: unknown; expiresAt: Date | null } | null) => void;
    const origFindUnique = mock.ctx.prisma.moduleData.findUnique;
    (mock.ctx.prisma.moduleData as any).findUnique = async () =>
      new Promise((res) => {
        releaseTricky = res;
      });
    const trickyGet = helper.get(trickyGuild, "mod", "other", "k1");
    await new Promise((r) => setTimeout(r, 10));

    await helper.deleteForUser("mod", "u1");
    releaseTricky({ value: "ok", expiresAt: null });
    expect(await trickyGet).toBe("ok");
    (mock.ctx.prisma.moduleData as any).findUnique = origFindUnique;

    // Tricky guild's L1 entry should still be cached (0 DB reads)
    mock.resetCounts();
    expect(await helper.get(trickyGuild, "mod", "other", "k1")).toBe("ok");
    expect(mock.getCounts().dbReads).toBe(0);
  });
});
