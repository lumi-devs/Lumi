import { describe, expect, it } from "vitest";
import { createModuleDataHelpers } from "../src/helpers/moduleData.js";

type HelperCtx = Parameters<typeof createModuleDataHelpers>[0];

function createMockContext() {
  const dbRows = new Map<string, { value: unknown; expiresAt: Date | null }>();
  const l2Cache = new Map<string, string>();
  let dbReads = 0;
  let dbFindManyCalls = 0;
  let l2Gets = 0;
  let l2GetManyCalls = 0;
  let deleteManyCalls: unknown[] = [];

  const keyFor = (
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
  ) => `${guildId}:${moduleName}:${targetId}:${key}`;

  const isExpired = (row: { expiresAt: Date | null }) =>
    row.expiresAt !== null && row.expiresAt.getTime() <= Date.now();

  const matchesContains = (
    target: unknown,
    subset: Record<string, unknown>,
  ): boolean => {
    if (!target || typeof target !== "object" || Array.isArray(target)) {
      return false;
    }
    const obj = target as Record<string, unknown>;
    return Object.entries(subset).every(([k, v]) => obj[k] === v);
  };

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
        findMany: async (args: {
          where: {
            guildId?: string;
            moduleName?: string;
            targetId?: string;
            key?: string | { in?: string[] };
          };
        }) => {
          dbFindManyCalls += 1;
          const inKeys =
            typeof args.where.key === "object" && args.where.key?.in
              ? new Set(args.where.key.in)
              : null;
          const results: Array<{
            guildId: string;
            moduleName: string;
            targetId: string;
            key: string;
            value: unknown;
            expiresAt: Date | null;
          }> = [];
          for (const [k, row] of dbRows) {
            const [g, m, t, entryKey] = k.split(":");
            if (
              (!args.where.guildId || args.where.guildId === g) &&
              (!args.where.moduleName || args.where.moduleName === m) &&
              (!args.where.targetId || args.where.targetId === t) &&
              (!inKeys || (entryKey !== undefined && inKeys.has(entryKey)))
            ) {
              results.push({
                guildId: g!,
                moduleName: m!,
                targetId: t!,
                key: entryKey!,
                value: row.value,
                expiresAt: row.expiresAt,
              });
            }
          }
          return results;
        },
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
      $queryRaw: async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        const sql = strings.join("?");
        if (sql.includes("DELETE FROM module_data") && sql.includes("@>")) {
          const [guildId, moduleName, targetId, key, matchJson] = values as [
            string,
            string,
            string,
            string,
            string,
          ];
          const k = keyFor(guildId, moduleName, targetId, key);
          const row = dbRows.get(k);
          const subset = JSON.parse(matchJson) as Record<string, unknown>;
          if (!row || !matchesContains(row.value, subset)) {
            return [];
          }
          dbRows.delete(k);
          return [{ value: row.value, expiresAt: row.expiresAt }];
        }
        if (
          sql.includes("DELETE FROM module_data") &&
          sql.includes("AND value =")
        ) {
          const [guildId, moduleName, targetId, key, expectedJson] = values as [
            string,
            string,
            string,
            string,
            string,
          ];
          const k = keyFor(guildId, moduleName, targetId, key);
          const row = dbRows.get(k);
          if (
            !row ||
            JSON.stringify(row.value) !== expectedJson
          ) {
            return [];
          }
          dbRows.delete(k);
          return [{ value: row.value, expiresAt: row.expiresAt }];
        }
        if (
          sql.includes("INSERT INTO module_data") &&
          sql.includes("::bigint")
        ) {
          const [
            _id,
            guildId,
            moduleName,
            targetId,
            key,
            step,
            expiresAt,
          ] = values as [
            string,
            string,
            string,
            string,
            string,
            number,
            Date | null,
          ];
          const k = keyFor(guildId, moduleName, targetId, key);
          const existing = dbRows.get(k);
          const base =
            !existing || isExpired(existing)
              ? 0
              : Number(existing.value ?? 0);
          const nextVal = base + step;
          const nextExpiresAt =
            expiresAt !== null
              ? expiresAt
              : !existing || isExpired(existing)
                ? null
                : existing.expiresAt;
          dbRows.set(k, { value: nextVal, expiresAt: nextExpiresAt });
          return [{ value: BigInt(nextVal) }];
        }
        if (
          sql.includes("INSERT INTO module_data") &&
          sql.includes("::numeric")
        ) {
          const [
            _id,
            guildId,
            moduleName,
            targetId,
            key,
            delta,
            expiresAt,
          ] = values as [
            string,
            string,
            string,
            string,
            string,
            number,
            Date | null,
          ];
          const minBound = values[11] as number | null;
          const maxBound = values[15] as number | null;
          const k = keyFor(guildId, moduleName, targetId, key);
          const existing = dbRows.get(k);
          const base =
            !existing || isExpired(existing)
              ? 0
              : Number(existing.value ?? 0);
          const nextVal = base + delta;
          if (
            (minBound !== null && nextVal < minBound) ||
            (maxBound !== null && nextVal > maxBound)
          ) {
            return [];
          }
          const nextExpiresAt =
            expiresAt !== null
              ? expiresAt
              : !existing || isExpired(existing)
                ? null
                : existing.expiresAt;
          dbRows.set(k, { value: nextVal, expiresAt: nextExpiresAt });
          return [{ value: nextVal }];
        }
        if (
          sql.includes("UPDATE module_data") &&
          sql.includes("::numeric")
        ) {
          const delta = values[0] as number;
          const expiresAt = values[3] as Date | null;
          const guildId = values[4] as string;
          const moduleName = values[5] as string;
          const targetId = values[6] as string;
          const key = values[7] as string;
          const minBound = values[8] as number | null;
          const maxBound = values[12] as number | null;
          const k = keyFor(guildId, moduleName, targetId, key);
          const existing = dbRows.get(k);
          if (!existing) {
            return [];
          }
          const base = isExpired(existing) ? 0 : Number(existing.value ?? 0);
          const nextVal = base + delta;
          if (
            (minBound !== null && nextVal < minBound) ||
            (maxBound !== null && nextVal > maxBound)
          ) {
            return [];
          }
          const nextExpiresAt =
            expiresAt !== null
              ? expiresAt
              : isExpired(existing)
                ? null
                : existing.expiresAt;
          dbRows.set(k, { value: nextVal, expiresAt: nextExpiresAt });
          return [{ value: nextVal }];
        }
        return [];
      },
    },
    cache: {
      get: async <T>(key: string): Promise<T | null> => {
        l2Gets += 1;
        const raw = l2Cache.get(key);
        return raw ? (JSON.parse(raw) as T) : null;
      },
      getMany: async <T>(keys: readonly string[]): Promise<Map<string, T | null>> => {
        l2GetManyCalls += 1;
        const result = new Map<string, T | null>();
        for (const key of keys) {
          const raw = l2Cache.get(key);
          result.set(key, raw ? (JSON.parse(raw) as T) : null);
        }
        return result;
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
    getCounts: () => ({
      dbReads,
      dbFindManyCalls,
      l2Gets,
      l2GetManyCalls,
      deleteManyCalls,
    }),
    resetCounts: () => {
      dbReads = 0;
      dbFindManyCalls = 0;
      l2Gets = 0;
      l2GetManyCalls = 0;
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

  it("sets expiresAt on incr when ttlMs is provided and invalidates L1/L2", async () => {
    const mock = createMockContext();
    const helper = createModuleDataHelpers(mock.ctx);

    await helper.set("g1", "mod", "t1", "counter", 1);
    expect(await helper.get("g1", "mod", "t1", "counter")).toBe(1);

    const next = await helper.incr("g1", "mod", "t1", "counter", 2, {
      ttlMs: 30,
    });
    expect(next).toBe(3);

    const row = mock.dbRows.get(mock.keyFor("g1", "mod", "t1", "counter"));
    expect(row?.expiresAt).toBeInstanceOf(Date);
    expect(await helper.get("g1", "mod", "t1", "counter")).toBe(3);

    await new Promise((r) => setTimeout(r, 45));
    const afterExpiry = await helper.incr("g1", "mod", "t1", "counter", 1);
    expect(afterExpiry).toBe(1);
  });

  it("batch-fetches L2 and DB in getMany while respecting expiresAt and hydrating L1/L2", async () => {
    const mock = createMockContext();
    const helper1 = createModuleDataHelpers(mock.ctx);
    const helper2 = createModuleDataHelpers(mock.ctx);

    await helper1.set("g1", "mod", "t1", "l1-key", "from-l1");
    await helper2.set("g1", "mod", "t1", "l2-key", "from-l2");
    mock.dbRows.set(mock.keyFor("g1", "mod", "t1", "db-key"), {
      value: "from-db",
      expiresAt: null,
    });
    mock.dbRows.set(mock.keyFor("g1", "mod", "t1", "expired-key"), {
      value: "stale",
      expiresAt: new Date(Date.now() - 10),
    });

    mock.resetCounts();
    const res = await helper1.getMany<string>("g1", "mod", "t1", [
      "l1-key",
      "l2-key",
      "db-key",
      "expired-key",
      "missing-key",
      "db-key",
    ]);

    expect(res).toEqual({
      "l1-key": "from-l1",
      "l2-key": "from-l2",
      "db-key": "from-db",
      "expired-key": null,
      "missing-key": null,
    });
    expect(mock.getCounts().l2GetManyCalls).toBe(1);
    expect(mock.getCounts().dbFindManyCalls).toBe(1);

    // Subsequent getMany should be served completely from L1
    mock.resetCounts();
    const res2 = await helper1.getMany<string>("g1", "mod", "t1", [
      "l1-key",
      "l2-key",
      "db-key",
      "missing-key",
    ]);
    expect(res2).toEqual({
      "l1-key": "from-l1",
      "l2-key": "from-l2",
      "db-key": "from-db",
      "missing-key": null,
    });
    expect(mock.getCounts().l2GetManyCalls).toBe(0);
    expect(mock.getCounts().dbFindManyCalls).toBe(0);
  });

  it("atomically claims and deletes matching rows in takeIf (object match and predicate)", async () => {
    const mock = createMockContext();
    const helper = createModuleDataHelpers(mock.ctx);

    await helper.set("g1", "dragme", "u1", "req", {
      requestId: "r-1",
      channelId: "c-1",
    });

    // Mismatched object does not delete
    const missed = await helper.takeIf<{ requestId: string; channelId: string }>(
      "g1",
      "dragme",
      "u1",
      "req",
      { requestId: "wrong" },
    );
    expect(missed).toBeNull();
    expect(await helper.get("g1", "dragme", "u1", "req")).toEqual({
      requestId: "r-1",
      channelId: "c-1",
    });

    // Matching object claims atomically and invalidates L1/L2
    const claimed = await helper.takeIf<{ requestId: string; channelId: string }>(
      "g1",
      "dragme",
      "u1",
      "req",
      { requestId: "r-1" },
    );
    expect(claimed).toEqual({ requestId: "r-1", channelId: "c-1" });
    expect(await helper.get("g1", "dragme", "u1", "req")).toBeNull();

    // Predicate match
    await helper.set("g1", "dragme", "u1", "pred", { count: 5 });
    expect(
      await helper.takeIf<{ count: number }>(
        "g1",
        "dragme",
        "u1",
        "pred",
        (v) => v.count > 10,
      ),
    ).toBeNull();
    expect(
      await helper.takeIf<{ count: number }>(
        "g1",
        "dragme",
        "u1",
        "pred",
        (v) => v.count === 5,
      ),
    ).toEqual({ count: 5 });
    expect(await helper.get("g1", "dragme", "u1", "pred")).toBeNull();
  });

  it("enforces min/max bounds atomically in incrBounded without overshooting", async () => {
    const mock = createMockContext();
    const helper = createModuleDataHelpers(mock.ctx);

    // Cannot decrement below min=0 on non-existent key
    expect(
      await helper.incrBounded("g1", "shop", "item1", "stock", -1, { min: 0 }),
    ).toEqual({ ok: false, value: 0 });
    expect(
      mock.dbRows.has(mock.keyFor("g1", "shop", "item1", "stock")),
    ).toBe(false);

    // Increment within max=5
    expect(
      await helper.incrBounded("g1", "shop", "item1", "stock", 3, {
        min: 0,
        max: 5,
        ttlMs: 1_000,
      }),
    ).toEqual({ ok: true, value: 3 });

    // Overshoot max=5 is rejected
    expect(
      await helper.incrBounded("g1", "shop", "item1", "stock", 4, {
        min: 0,
        max: 5,
      }),
    ).toEqual({ ok: false, value: 3 });

    // Valid decrement succeeds and invalidates L1/L2
    expect(await helper.get("g1", "shop", "item1", "stock")).toBe(3);
    expect(
      await helper.incrBounded("g1", "shop", "item1", "stock", -2, { min: 0 }),
    ).toEqual({ ok: true, value: 1 });
    expect(await helper.get("g1", "shop", "item1", "stock")).toBe(1);
  });
});
