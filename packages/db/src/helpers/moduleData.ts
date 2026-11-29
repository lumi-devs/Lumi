import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { DbContext } from "../context.js";

export interface ModuleDataEntry<T = unknown> {
  guildId: string;
  moduleName: string;
  targetId: string;
  key: string;
  value: T;
  expiresAt: Date | null;
}

export interface ModuleDataQuery {
  guildId?: string;
  moduleName: string;
  targetId?: string;
  key?: string;
  prefix?: string;
  after?: { guildId: string; targetId: string; key: string };
  limit?: number;
}

export interface ModuleDataSetOptions {
  ttlMs?: number;
}

const DefaultLimit = 1_000;
const MaxLimit = 5_000;
const CacheTtlMs = 60_000;
const VersionTtlMs = CacheTtlMs * 2;
const NegativeTtlMs = 10_000;
const MaxL1Entries = 4096;
const L1TtlMs = 10_000;

interface L1CacheEntry {
  expiresAt: number;
  hit: boolean;
  value?: unknown;
  guildId: string;
  moduleName: string;
  targetId: string;
}

function l1Key(
  guildId: string,
  moduleName: string,
  targetId: string,
  key: string,
): string {
  return `${guildId.length}:${guildId}:${moduleName.length}:${moduleName}:${targetId.length}:${targetId}:${key.length}:${key}`;
}

function parseL1Key(
  memKey: string,
): { guildId: string; moduleName: string; targetId: string; key: string } | null {
  const segments: string[] = [];
  let pos = 0;
  for (let i = 0; i < 4; i++) {
    const colonIdx = memKey.indexOf(":", pos);
    if (colonIdx === -1) return null;
    const len = Number(memKey.slice(pos, colonIdx));
    if (!Number.isInteger(len) || len < 0) return null;
    const start = colonIdx + 1;
    const end = start + len;
    if (end > memKey.length) return null;
    segments.push(memKey.slice(start, end));
    pos = end;
    if (i < 3) {
      if (memKey[pos] !== ":") return null;
      pos += 1;
    }
  }
  if (pos !== memKey.length) return null;
  return {
    guildId: segments[0]!,
    moduleName: segments[1]!,
    targetId: segments[2]!,
    key: segments[3]!,
  };
}

function l1Ttl(expiresAt: Date | null): number {
  if (!expiresAt) return L1TtlMs;
  return Math.max(1, Math.min(L1TtlMs, expiresAt.getTime() - Date.now()));
}

function cacheKey(
  guildId: string,
  moduleName: string,
  targetId: string,
  version: number,
  key: string,
): string {
  return `module-data:${guildId}:${moduleName}:${targetId.length}:${targetId}:${version}:${key.length}:${key}`;
}

function versionKey(
  guildId: string,
  moduleName: string,
  targetId: string,
): string {
  return `module-data-version:${guildId}:${moduleName}:${targetId.length}:${targetId}`;
}

function cacheTtl(expiresAt: Date | null): number {
  if (!expiresAt) return CacheTtlMs;
  return Math.max(1, Math.min(CacheTtlMs, expiresAt.getTime() - Date.now()));
}

export function createModuleDataHelpers(ctx: DbContext) {
  const { prisma, cache } = ctx;
  const l1Cache = new Map<string, L1CacheEntry>();
  const inflight = new Map<string, Promise<unknown>>();

  function l1Get(key: string): L1CacheEntry | undefined {
    const entry = l1Cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      l1Cache.delete(key);
      return undefined;
    }
    l1Cache.delete(key);
    l1Cache.set(key, entry);
    return entry;
  }

  function l1Set(key: string, entry: L1CacheEntry): void {
    if (l1Cache.has(key)) {
      l1Cache.delete(key);
    } else {
      while (l1Cache.size >= MaxL1Entries) {
        const oldest = l1Cache.keys().next().value;
        if (oldest === undefined) break;
        l1Cache.delete(oldest);
      }
    }
    l1Cache.set(key, entry);
  }

  function invalidateL1Key(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
  ): void {
    const memKey = l1Key(guildId, moduleName, targetId, key);
    l1Cache.delete(memKey);
    inflight.delete(memKey);
  }

  function invalidateL1Target(
    guildId: string,
    moduleName: string,
    targetId: string,
  ): void {
    for (const [memKey, entry] of l1Cache) {
      if (
        entry.guildId === guildId &&
        entry.moduleName === moduleName &&
        entry.targetId === targetId
      ) {
        l1Cache.delete(memKey);
      }
    }
    const prefix = `${guildId.length}:${guildId}:${moduleName.length}:${moduleName}:${targetId.length}:${targetId}:`;
    for (const memKey of inflight.keys()) {
      if (memKey.startsWith(prefix)) inflight.delete(memKey);
    }
  }

  function invalidateL1Module(guildId: string, moduleName: string): void {
    for (const [memKey, entry] of l1Cache) {
      if (entry.guildId === guildId && entry.moduleName === moduleName) {
        l1Cache.delete(memKey);
      }
    }
    const prefix = `${guildId.length}:${guildId}:${moduleName.length}:${moduleName}:`;
    for (const memKey of inflight.keys()) {
      if (memKey.startsWith(prefix)) inflight.delete(memKey);
    }
  }

  function invalidateL1User(moduleName: string, userId: string): void {
    for (const [memKey, entry] of l1Cache) {
      if (entry.moduleName === moduleName && entry.targetId === userId) {
        l1Cache.delete(memKey);
      }
    }
    for (const memKey of inflight.keys()) {
      const parsed = parseL1Key(memKey);
      if (
        parsed &&
        parsed.moduleName === moduleName &&
        parsed.targetId === userId
      ) {
        inflight.delete(memKey);
      }
    }
  }

  async function readRow(
    guildId: string,
    moduleName: string,
    targetId: string,
    key: string,
  ): Promise<{ value: unknown; expiresAt: Date | null } | null> {
    return prisma.moduleData.findUnique({
      where: {
        guildId_moduleName_targetId_key: {
          guildId,
          moduleName,
          targetId,
          key,
        },
      },
      select: { value: true, expiresAt: true },
    });
  }

  async function readVersion(
    guildId: string,
    moduleName: string,
    targetId: string,
  ): Promise<number> {
    try {
      const raw = await cache.getString(
        versionKey(guildId, moduleName, targetId),
      );
      if (raw === null) return 0;
      const parsed = Number(raw);
      return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  }

  async function bumpVersion(
    guildId: string,
    moduleName: string,
    targetId: string,
  ): Promise<void> {
    try {
      await cache.incr(versionKey(guildId, moduleName, targetId), VersionTtlMs);
    } catch {
      return;
    }
  }

  async function dropCache(
    guildId: string,
    moduleName: string,
    targetId: string,
    keys: readonly string[],
  ): Promise<void> {
    if (keys.length === 0) return;
    try {
      const version = await readVersion(guildId, moduleName, targetId);
      await Promise.all(
        keys.map((key) =>
          cache.del(cacheKey(guildId, moduleName, targetId, version, key)),
        ),
      );
    } catch {
      await bumpVersion(guildId, moduleName, targetId);
    }
  }

  return {
    async get<T>(
      guildId: string,
      moduleName: string,
      targetId: string,
      key: string,
    ): Promise<T | null> {
      const memKey = l1Key(guildId, moduleName, targetId, key);
      const l1Hit = l1Get(memKey);
      if (l1Hit) {
        return l1Hit.hit ? ((l1Hit.value as T) ?? null) : null;
      }

      const existingFlight = inflight.get(memKey);
      if (existingFlight) {
        return (await existingFlight) as T | null;
      }

      const flight: { promise?: Promise<unknown> } = {};
      const flightPromise: Promise<unknown> = (async () => {
        const version = await readVersion(guildId, moduleName, targetId);
        const cachedKey = cacheKey(guildId, moduleName, targetId, version, key);
        try {
          const cached = await cache.get<{
            hit: boolean;
            value?: T;
            expiresAtMs?: number;
          }>(cachedKey);
          if (cached) {
            if (
              cached.hit &&
              cached.expiresAtMs !== undefined &&
              cached.expiresAtMs <= Date.now()
            ) {
              return null;
            }
            const val = cached.hit ? (cached.value ?? null) : null;
            const remainingTtlMs =
              cached.expiresAtMs !== undefined
                ? Math.max(1, Math.min(L1TtlMs, cached.expiresAtMs - Date.now()))
                : L1TtlMs;
            if (inflight.get(memKey) === flight.promise) {
              l1Set(memKey, {
                expiresAt: Date.now() + remainingTtlMs,
                hit: cached.hit,
                ...(cached.hit ? { value: cached.value } : {}),
                guildId,
                moduleName,
                targetId,
              });
            }
            return val;
          }
        } catch {
          const fallback = await readRow(guildId, moduleName, targetId, key);
          if (!fallback) return null;
          if (
            fallback.expiresAt !== null &&
            fallback.expiresAt.getTime() <= Date.now()
          ) {
            return null;
          }
          if (inflight.get(memKey) === flight.promise) {
            l1Set(memKey, {
              expiresAt: Date.now() + l1Ttl(fallback.expiresAt),
              hit: true,
              value: fallback.value,
              guildId,
              moduleName,
              targetId,
            });
          }
          return fallback.value as T;
        }

        const row = await readRow(guildId, moduleName, targetId, key);
        if (
          !row ||
          (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now())
        ) {
          if (inflight.get(memKey) === flight.promise) {
            try {
              if (!row) {
                await cache.set(cachedKey, { hit: false }, NegativeTtlMs);
              } else {
                await cache.del(cachedKey);
              }
            } catch {
              // ignore L2 cache error
            }
          }
          if (row) {
            await prisma.moduleData
              .delete({
                where: {
                  guildId_moduleName_targetId_key: {
                    guildId,
                    moduleName,
                    targetId,
                    key,
                  },
                },
              })
              .catch(() => undefined);
          }
          if (inflight.get(memKey) === flight.promise) {
            l1Set(memKey, {
              expiresAt: Date.now() + L1TtlMs,
              hit: false,
              guildId,
              moduleName,
              targetId,
            });
          }
          return null;
        }

        const value = row.value as T;
        if (inflight.get(memKey) === flight.promise) {
          l1Set(memKey, {
            expiresAt: Date.now() + l1Ttl(row.expiresAt),
            hit: true,
            value,
            guildId,
            moduleName,
            targetId,
          });
          const expiresAtMs = row.expiresAt?.getTime();
          try {
            await cache.set(
              cachedKey,
              {
                hit: true,
                value,
                ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
              },
              cacheTtl(row.expiresAt),
            );
          } catch {
            // ignore cache write failure
          }
        }
        return value;
      })();

      flight.promise = flightPromise;
      inflight.set(memKey, flightPromise);
      try {
        return (await flightPromise) as T | null;
      } finally {
        if (inflight.get(memKey) === flightPromise) {
          inflight.delete(memKey);
        }
      }
    },

    async set<T>(
      guildId: string,
      moduleName: string,
      targetId: string,
      key: string,
      value: T,
      options: ModuleDataSetOptions = {},
    ): Promise<void> {
      const expiresAt =
        options.ttlMs === undefined
          ? null
          : new Date(Date.now() + Math.max(1, options.ttlMs));
      await prisma.moduleData.upsert({
        where: {
          guildId_moduleName_targetId_key: {
            guildId,
            moduleName,
            targetId,
            key,
          },
        },
        update: { value: value as Prisma.InputJsonValue, expiresAt },
        create: {
          id: randomUUID(),
          guildId,
          moduleName,
          targetId,
          key,
          value: value as Prisma.InputJsonValue,
          expiresAt,
        },
      });
      invalidateL1Key(guildId, moduleName, targetId, key);
      const version = await readVersion(guildId, moduleName, targetId);
      const expiresAtMs = expiresAt?.getTime();
      try {
        await cache.set(
          cacheKey(guildId, moduleName, targetId, version, key),
          {
            hit: true,
            value,
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
          },
          cacheTtl(expiresAt),
        );
      } catch {
        return;
      }
    },

    async take<T>(
      guildId: string,
      moduleName: string,
      targetId: string,
      key: string,
    ): Promise<T | null> {
      const rows = await prisma.$queryRaw<
        Array<{ value: unknown; expiresAt: Date | null }>
      >`
        DELETE FROM module_data
        WHERE guild_id = ${guildId}
          AND module_name = ${moduleName}
          AND target_id = ${targetId}
          AND key = ${key}
        RETURNING value, expires_at AS "expiresAt"
      `;
      invalidateL1Key(guildId, moduleName, targetId, key);
      const row = rows[0];
      if (!row) {
        await dropCache(guildId, moduleName, targetId, [key]);
        return null;
      }
      await dropCache(guildId, moduleName, targetId, [key]);
      if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
        return null;
      }
      return row.value as T;
    },

    async delete(
      guildId: string,
      moduleName: string,
      targetId: string,
      key: string,
    ): Promise<number> {
      const result = await prisma.moduleData.deleteMany({
        where: { guildId, moduleName, targetId, key },
      });
      invalidateL1Key(guildId, moduleName, targetId, key);
      await dropCache(guildId, moduleName, targetId, [key]);
      return result.count;
    },

    async deleteTarget(
      guildId: string,
      moduleName: string,
      targetId: string,
    ): Promise<number> {
      const keys = await prisma.moduleData.findMany({
        where: { guildId, moduleName, targetId },
        select: { key: true },
      });
      const result = await prisma.moduleData.deleteMany({
        where: { guildId, moduleName, targetId },
      });
      invalidateL1Target(guildId, moduleName, targetId);
      await dropCache(
        guildId,
        moduleName,
        targetId,
        keys.map((entry) => entry.key),
      );
      await bumpVersion(guildId, moduleName, targetId);
      return result.count;
    },

    async deleteModule(guildId: string, moduleName: string): Promise<number> {
      const rows = await prisma.$queryRaw<Array<{ targetId: string }>>`
        DELETE FROM module_data
        WHERE guild_id = ${guildId}
          AND module_name = ${moduleName}
        RETURNING target_id AS "targetId"
      `;
      invalidateL1Module(guildId, moduleName);
      const targetIds = new Set(rows.map((row) => row.targetId));
      await Promise.all(
        [...targetIds].map((targetId) =>
          bumpVersion(guildId, moduleName, targetId),
        ),
      );
      return rows.length;
    },

    async deleteForUser(moduleName: string, userId: string): Promise<number> {
      const rows = await prisma.$queryRaw<Array<{ guildId: string }>>`
        DELETE FROM module_data
        WHERE module_name = ${moduleName}
          AND target_id = ${userId}
        RETURNING guild_id AS "guildId"
      `;
      invalidateL1User(moduleName, userId);
      const guildIds = new Set(rows.map((row) => row.guildId));
      await Promise.all(
        [...guildIds].map((guildId) =>
          bumpVersion(guildId, moduleName, userId),
        ),
      );
      return rows.length;
    },

    async deleteForGuildUser(
      guildId: string,
      moduleName: string,
      userId: string,
    ): Promise<number> {
      const keys = await prisma.moduleData.findMany({
        where: { guildId, moduleName, targetId: userId },
        select: { key: true },
      });
      const result = await prisma.moduleData.deleteMany({
        where: { guildId, moduleName, targetId: userId },
      });
      invalidateL1Target(guildId, moduleName, userId);
      await dropCache(
        guildId,
        moduleName,
        userId,
        keys.map((entry) => entry.key),
      );
      await bumpVersion(guildId, moduleName, userId);
      return result.count;
    },

    async list<T>(query: ModuleDataQuery): Promise<Array<ModuleDataEntry<T>>> {
      const now = new Date();
      const keyFilter =
        query.prefix !== undefined
          ? { startsWith: query.prefix }
          : query.key !== undefined
            ? query.key
            : undefined;
      const after = query.after;
      const cursor: Prisma.ModuleDataWhereInput | null = after
        ? {
            OR: [
              { guildId: { gt: after.guildId } },
              { guildId: after.guildId, targetId: { gt: after.targetId } },
              {
                guildId: after.guildId,
                targetId: after.targetId,
                key: { gt: after.key },
              },
            ],
          }
        : null;
      const rows = await prisma.moduleData.findMany({
        where: {
          ...(query.guildId !== undefined ? { guildId: query.guildId } : {}),
          moduleName: query.moduleName,
          ...(query.targetId !== undefined ? { targetId: query.targetId } : {}),
          ...(keyFilter !== undefined ? { key: keyFilter } : {}),
          AND: [
            { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
            ...(cursor ? [cursor] : []),
          ],
        },
        orderBy: [{ guildId: "asc" }, { targetId: "asc" }, { key: "asc" }],
        take:
          query.limit === undefined || !Number.isFinite(query.limit)
            ? DefaultLimit
            : Math.max(1, Math.min(MaxLimit, Math.trunc(query.limit))),
        select: {
          guildId: true,
          moduleName: true,
          targetId: true,
          key: true,
          value: true,
          expiresAt: true,
        },
      });
      return rows.map((row) => ({
        guildId: row.guildId,
        moduleName: row.moduleName,
        targetId: row.targetId,
        key: row.key,
        value: row.value as T,
        expiresAt: row.expiresAt,
      }));
    },

    async incr(
      guildId: string,
      moduleName: string,
      targetId: string,
      key: string,
      delta = 1,
    ): Promise<number> {
      const step = Math.trunc(delta);
      const rows = await prisma.$queryRaw<Array<{ value: bigint }>>`
        INSERT INTO module_data (
          id, guild_id, module_name, target_id, key, value, created_at, updated_at
        )
        VALUES (
          ${randomUUID()}, ${guildId}, ${moduleName}, ${targetId}, ${key},
          to_jsonb(${step}::bigint), NOW(), NOW()
        )
        ON CONFLICT (guild_id, module_name, target_id, key) DO UPDATE
        SET value = to_jsonb(
          COALESCE(NULLIF(module_data.value #>> '{}', '')::bigint, 0) + ${step}::bigint
        ),
        updated_at = NOW()
        RETURNING (value #>> '{}')::bigint AS value
      `;
      invalidateL1Key(guildId, moduleName, targetId, key);
      await dropCache(guildId, moduleName, targetId, [key]);
      return Number(rows[0]?.value ?? 0);
    },

    async count(
      guildId: string,
      moduleName: string,
      targetId?: string,
    ): Promise<number> {
      return prisma.moduleData.count({
        where: {
          guildId,
          moduleName,
          ...(targetId !== undefined ? { targetId } : {}),
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      });
    },
  };
}
