import { randomUUID } from "node:crypto";
import { TTL } from "@lumi/module-kit";
import { logger } from "@lumi/observability";
import { Prisma } from "@prisma/client";
import type { DbContext } from "../context.js";

export type ModuleDataScope = "guild" | "user" | "global";

export interface ModuleDataEntry<T = unknown> {
  id: string;
  scope: ModuleDataScope;
  guildId: string | null;
  moduleName: string;
  targetId: string;
  key: string;
  value: T;
  expiresAt: Date | null;
}

export interface ModuleDataQuery {
  scope?: ModuleDataScope;
  guildId?: string | null;
  moduleName: string;
  targetId?: string;
  key?: string;
  prefix?: string;
  after?: { id: string };
  limit?: number;
}

export interface ModuleDataListPage<T = unknown> {
  rows: Array<ModuleDataEntry<T>>;
  hasMore: boolean;
}

export interface ModuleDataSetOptions {
  ttlMs?: number;
}

export interface ModuleDataIncrBounds {
  min?: number;
  max?: number;
  ttlMs?: number;
}

export interface ModuleDataSweepOptions {
  retentionMs?: number;
  batchSize?: number;
  maxBatches?: number;
}

const DefaultLimit = 1_000;
const MaxLimit = 5_000;
const ExpiredRetentionMs = 86_400_000;
const SweepBatchSize = 5_000;
const SweepMaxBatches = 20;
const MaxL1Entries = 4096;

interface L1CacheEntry {
  expiresAt: number;
  hit: boolean;
  value?: unknown;
  owner: string;
  moduleName: string;
  targetId: string;
}

function ownerOf(guildId: string | null): string {
  return guildId ?? "";
}

export function moduleDataScopeFor(
  guildId: string | null,
  targetId: string,
): ModuleDataScope {
  if (guildId !== null) return "guild";
  return targetId.startsWith("user:") ? "user" : "global";
}

function l1Key(
  guildId: string | null,
  moduleName: string,
  targetId: string,
  key: string,
): string {
  const owner = ownerOf(guildId);
  return `${owner.length}:${owner}:${moduleName.length}:${moduleName}:${targetId.length}:${targetId}:${key.length}:${key}`;
}

function parseL1Key(memKey: string): {
  owner: string;
  moduleName: string;
  targetId: string;
  key: string;
} | null {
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
    owner: segments[0]!,
    moduleName: segments[1]!,
    targetId: segments[2]!,
    key: segments[3]!,
  };
}

function l1Ttl(expiresAt: Date | null): number {
  if (!expiresAt) return TTL.moduleDataL1;
  return Math.max(1, Math.min(TTL.moduleDataL1, expiresAt.getTime() - Date.now()));
}

function cacheKey(
  guildId: string | null,
  moduleName: string,
  targetId: string,
  version: number,
  key: string,
): string {
  return `module-data:${ownerOf(guildId)}:${moduleName}:${targetId.length}:${targetId}:${version}:${key.length}:${key}`;
}

function versionKey(
  guildId: string | null,
  moduleName: string,
  targetId: string,
): string {
  return `module-data-version:${ownerOf(guildId)}:${moduleName}:${targetId.length}:${targetId}`;
}

function cacheTtl(expiresAt: Date | null): number {
  if (!expiresAt) return TTL.moduleData;
  return Math.max(1, Math.min(TTL.moduleData, expiresAt.getTime() - Date.now()));
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DefaultLimit;
  return Math.max(1, Math.min(MaxLimit, Math.trunc(limit)));
}

function guildPredicate(guildId: string | null): Prisma.Sql {
  return guildId === null
    ? Prisma.sql`"guild_id" IS NULL`
    : Prisma.sql`"guild_id" = ${guildId}`;
}

function conflictTarget(guildId: string | null): Prisma.Sql {
  return guildId === null
    ? Prisma.sql`ON CONFLICT ("module_name", "target_id", "key") WHERE "guild_id" IS NULL`
    : Prisma.sql`ON CONFLICT ("guild_id", "module_name", "target_id", "key") WHERE "guild_id" IS NOT NULL`;
}

const saturatedNamespaces = new Set<string>();

function recordSaturation(moduleName: string, limit: number): void {
  if (saturatedNamespaces.has(moduleName)) return;
  saturatedNamespaces.add(moduleName);
  logger.warn(
    "module_data list page hit its limit; callers must paginate with the returned cursor",
    { namespace: moduleName, limit },
  );
}

export function createModuleDataHelpers(ctx: DbContext) {
  const { prisma, cache } = ctx;
  const l1Cache = new Map<string, L1CacheEntry>();
  const inflight = new Map<string, Promise<unknown>>();
  let mutationEpoch = 0;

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
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
  ): void {
    mutationEpoch += 1;
    const memKey = l1Key(guildId, moduleName, targetId, key);
    l1Cache.delete(memKey);
    inflight.delete(memKey);
  }

  function invalidateL1Target(
    guildId: string | null,
    moduleName: string,
    targetId: string,
  ): void {
    mutationEpoch += 1;
    const owner = ownerOf(guildId);
    for (const [memKey, entry] of l1Cache) {
      if (
        entry.owner === owner &&
        entry.moduleName === moduleName &&
        entry.targetId === targetId
      ) {
        l1Cache.delete(memKey);
      }
    }
    const prefix = `${owner.length}:${owner}:${moduleName.length}:${moduleName}:${targetId.length}:${targetId}:`;
    for (const memKey of inflight.keys()) {
      if (memKey.startsWith(prefix)) inflight.delete(memKey);
    }
  }

  function invalidateL1Module(guildId: string | null, moduleName: string): void {
    mutationEpoch += 1;
    const owner = ownerOf(guildId);
    for (const [memKey, entry] of l1Cache) {
      if (entry.owner === owner && entry.moduleName === moduleName) {
        l1Cache.delete(memKey);
      }
    }
    const prefix = `${owner.length}:${owner}:${moduleName.length}:${moduleName}:`;
    for (const memKey of inflight.keys()) {
      if (memKey.startsWith(prefix)) inflight.delete(memKey);
    }
  }

  function invalidateL1User(moduleName: string, userId: string): void {
    mutationEpoch += 1;
    const targets = new Set([userId, `user:${userId}`]);
    for (const [memKey, entry] of l1Cache) {
      if (entry.moduleName === moduleName && targets.has(entry.targetId)) {
        l1Cache.delete(memKey);
      }
    }
    for (const memKey of inflight.keys()) {
      const parsed = parseL1Key(memKey);
      if (
        parsed &&
        parsed.moduleName === moduleName &&
        targets.has(parsed.targetId)
      ) {
        inflight.delete(memKey);
      }
    }
  }

  async function readRow(
    guildId: string | null,
    moduleName: string,
    targetId: string,
    key: string,
  ): Promise<{ value: unknown; expiresAt: Date | null } | null> {
    return prisma.moduleData.findFirst({
      where: { guildId, moduleName, targetId, key },
      select: { value: true, expiresAt: true },
    });
  }

  async function readVersion(
    guildId: string | null,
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
    guildId: string | null,
    moduleName: string,
    targetId: string,
  ): Promise<void> {
    try {
      await cache.incr(versionKey(guildId, moduleName, targetId), TTL.moduleDataVersion);
    } catch {
      return;
    }
  }

  async function dropCache(
    guildId: string | null,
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
      guildId: string | null,
      moduleName: string,
      targetId: string,
      key: string,
    ): Promise<T | null> {
      const owner = ownerOf(guildId);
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
                ? Math.max(
                    1,
                    Math.min(TTL.moduleDataL1, cached.expiresAtMs - Date.now()),
                  )
                : TTL.moduleDataL1;
            if (inflight.get(memKey) === flight.promise) {
              l1Set(memKey, {
                expiresAt: Date.now() + remainingTtlMs,
                hit: cached.hit,
                ...(cached.hit ? { value: cached.value } : {}),
                owner,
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
              owner,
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
                await cache.set(cachedKey, { hit: false }, TTL.moduleDataNegative);
              } else {
                await cache.del(cachedKey);
              }
            } catch {}
          }
          if (row) {
            await prisma.moduleData
              .deleteMany({ where: { guildId, moduleName, targetId, key } })
              .catch(() => undefined);
          }
          if (inflight.get(memKey) === flight.promise) {
            l1Set(memKey, {
              expiresAt: Date.now() + TTL.moduleDataL1,
              hit: false,
              owner,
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
            owner,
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
          } catch {}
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

    async getMany<T>(
      guildId: string | null,
      moduleName: string,
      targetId: string,
      keys: readonly string[],
    ): Promise<Record<string, T | null>> {
      const output: Record<string, T | null> = {};
      if (keys.length === 0) return output;
      const owner = ownerOf(guildId);

      const uniqueKeys = [...new Set(keys)];
      const l1MissedKeys: string[] = [];

      for (const key of uniqueKeys) {
        const memKey = l1Key(guildId, moduleName, targetId, key);
        const l1Hit = l1Get(memKey);
        if (l1Hit) {
          output[key] = l1Hit.hit ? ((l1Hit.value as T) ?? null) : null;
        } else {
          output[key] = null;
          l1MissedKeys.push(key);
        }
      }

      if (l1MissedKeys.length === 0) return output;

      const version = await readVersion(guildId, moduleName, targetId);
      const l2Keys = l1MissedKeys.map((key) =>
        cacheKey(guildId, moduleName, targetId, version, key),
      );
      const dbMissedKeys: string[] = [];

      try {
        const l2Map = await cache.getMany<{
          hit: boolean;
          value?: T;
          expiresAtMs?: number;
        }>(l2Keys);
        const nowMs = Date.now();
        for (let i = 0; i < l1MissedKeys.length; i++) {
          const key = l1MissedKeys[i]!;
          const cached = l2Map.get(l2Keys[i]!);
          if (!cached) {
            dbMissedKeys.push(key);
            continue;
          }
          if (
            cached.hit &&
            cached.expiresAtMs !== undefined &&
            cached.expiresAtMs <= nowMs
          ) {
            output[key] = null;
            continue;
          }
          const val = cached.hit ? ((cached.value as T) ?? null) : null;
          output[key] = val;
          const remainingTtlMs =
            cached.expiresAtMs !== undefined
              ? Math.max(1, Math.min(TTL.moduleDataL1, cached.expiresAtMs - nowMs))
              : TTL.moduleDataL1;
          l1Set(l1Key(guildId, moduleName, targetId, key), {
            expiresAt: nowMs + remainingTtlMs,
            hit: cached.hit,
            ...(cached.hit ? { value: cached.value } : {}),
            owner,
            moduleName,
            targetId,
          });
        }
      } catch {
        dbMissedKeys.push(...l1MissedKeys);
      }

      if (dbMissedKeys.length === 0) return output;

      const epochBefore = mutationEpoch;
      const now = new Date();
      const rows = await prisma.moduleData.findMany({
        where: {
          guildId,
          moduleName,
          targetId,
          key: { in: dbMissedKeys },
        },
        select: { key: true, value: true, expiresAt: true },
      });

      const canWriteCache = mutationEpoch === epochBefore;
      const rowsByKey = new Map(rows.map((row) => [row.key, row]));
      const l2Writes: Promise<unknown>[] = [];

      for (const key of dbMissedKeys) {
        const row = rowsByKey.get(key);
        const memKey = l1Key(guildId, moduleName, targetId, key);
        const cKey = cacheKey(guildId, moduleName, targetId, version, key);
        if (
          !row ||
          (row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime())
        ) {
          output[key] = null;
          if (canWriteCache) {
            l1Set(memKey, {
              expiresAt: Date.now() + TTL.moduleDataL1,
              hit: false,
              owner,
              moduleName,
              targetId,
            });
            if (!row) {
              l2Writes.push(
                cache
                  .set(cKey, { hit: false }, TTL.moduleDataNegative)
                  .catch(() => undefined),
              );
            } else {
              l2Writes.push(cache.del(cKey).catch(() => undefined));
            }
          }
          continue;
        }

        const value = row.value as T;
        output[key] = value;
        if (canWriteCache) {
          l1Set(memKey, {
            expiresAt: Date.now() + l1Ttl(row.expiresAt),
            hit: true,
            value,
            owner,
            moduleName,
            targetId,
          });
          const expiresAtMs = row.expiresAt?.getTime();
          l2Writes.push(
            cache
              .set(
                cKey,
                {
                  hit: true,
                  value,
                  ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
                },
                cacheTtl(row.expiresAt),
              )
              .catch(() => undefined),
          );
        }
      }

      if (l2Writes.length > 0) {
        await Promise.all(l2Writes);
      }

      return output;
    },

    async set<T>(
      guildId: string | null,
      moduleName: string,
      targetId: string,
      key: string,
      value: T,
      options: ModuleDataSetOptions = {},
    ): Promise<void> {
      mutationEpoch += 1;
      const expiresAt =
        options.ttlMs === undefined
          ? null
          : new Date(Date.now() + Math.max(1, options.ttlMs));
      const scope = moduleDataScopeFor(guildId, targetId);
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "module_data" (
          "id", "scope", "guild_id", "module_name", "target_id", "key",
          "value", "expires_at", "created_at", "updated_at"
        )
        VALUES (
          ${randomUUID()}, ${scope}::"module_data_scope", ${guildId},
          ${moduleName}, ${targetId}, ${key},
          ${JSON.stringify(value)}::jsonb, ${expiresAt}::timestamp, NOW(), NOW()
        )
        ${conflictTarget(guildId)}
        DO UPDATE SET
          "value" = EXCLUDED."value",
          "expires_at" = EXCLUDED."expires_at",
          "updated_at" = NOW()
      `);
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
      guildId: string | null,
      moduleName: string,
      targetId: string,
      key: string,
    ): Promise<T | null> {
      mutationEpoch += 1;
      const rows = await prisma.$queryRaw<
        Array<{ value: unknown; expiresAt: Date | null }>
      >(Prisma.sql`
        DELETE FROM "module_data"
        WHERE ${guildPredicate(guildId)}
          AND "module_name" = ${moduleName}
          AND "target_id" = ${targetId}
          AND "key" = ${key}
        RETURNING "value", "expires_at" AS "expiresAt"
      `);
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

    async takeIf<T>(
      guildId: string | null,
      moduleName: string,
      targetId: string,
      key: string,
      match: Record<string, unknown> | ((value: T) => boolean),
    ): Promise<T | null> {
      if (typeof match === "function") {
        const row = await readRow(guildId, moduleName, targetId, key);
        if (
          !row ||
          (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now())
        ) {
          return null;
        }
        const candidate = row.value as T;
        if (!match(candidate)) {
          return null;
        }
        mutationEpoch += 1;
        const deleted = await prisma.$queryRaw<
          Array<{ value: unknown; expiresAt: Date | null }>
        >(Prisma.sql`
          DELETE FROM "module_data"
          WHERE ${guildPredicate(guildId)}
            AND "module_name" = ${moduleName}
            AND "target_id" = ${targetId}
            AND "key" = ${key}
            AND "value" = ${JSON.stringify(row.value)}::jsonb
          RETURNING "value", "expires_at" AS "expiresAt"
        `);
        const taken = deleted[0];
        if (!taken) {
          return null;
        }
        invalidateL1Key(guildId, moduleName, targetId, key);
        await dropCache(guildId, moduleName, targetId, [key]);
        if (
          taken.expiresAt !== null &&
          taken.expiresAt.getTime() <= Date.now()
        ) {
          return null;
        }
        return taken.value as T;
      }

      mutationEpoch += 1;
      const rows = await prisma.$queryRaw<
        Array<{ value: unknown; expiresAt: Date | null }>
      >(Prisma.sql`
        DELETE FROM "module_data"
        WHERE ${guildPredicate(guildId)}
          AND "module_name" = ${moduleName}
          AND "target_id" = ${targetId}
          AND "key" = ${key}
          AND "value" @> ${JSON.stringify(match)}::jsonb
        RETURNING "value", "expires_at" AS "expiresAt"
      `);
      const row = rows[0];
      if (!row) {
        return null;
      }
      invalidateL1Key(guildId, moduleName, targetId, key);
      await dropCache(guildId, moduleName, targetId, [key]);
      if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
        return null;
      }
      return row.value as T;
    },

    async delete(
      guildId: string | null,
      moduleName: string,
      targetId: string,
      key: string,
    ): Promise<number> {
      mutationEpoch += 1;
      const result = await prisma.moduleData.deleteMany({
        where: { guildId, moduleName, targetId, key },
      });
      invalidateL1Key(guildId, moduleName, targetId, key);
      await dropCache(guildId, moduleName, targetId, [key]);
      return result.count;
    },

    async deleteTarget(
      guildId: string | null,
      moduleName: string,
      targetId: string,
    ): Promise<number> {
      mutationEpoch += 1;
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

    async deleteModule(
      guildId: string | null,
      moduleName: string,
    ): Promise<number> {
      mutationEpoch += 1;
      const rows = await prisma.$queryRaw<Array<{ targetId: string }>>(
        Prisma.sql`
          DELETE FROM "module_data"
          WHERE ${guildPredicate(guildId)}
            AND "module_name" = ${moduleName}
          RETURNING "target_id" AS "targetId"
        `,
      );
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
      mutationEpoch += 1;
      const rows = await prisma.$queryRaw<Array<{ guildId: string | null }>>(
        Prisma.sql`
          DELETE FROM "module_data"
          WHERE "module_name" = ${moduleName}
            AND ("target_id" = ${userId} OR "target_id" = ${`user:${userId}`})
          RETURNING "guild_id" AS "guildId"
        `,
      );
      invalidateL1User(moduleName, userId);
      const owners = new Set(rows.map((row) => row.guildId));
      await Promise.all(
        [...owners].map((owner) => bumpVersion(owner, moduleName, userId)),
      );
      return rows.length;
    },

    async deleteForGuildUser(
      guildId: string | null,
      moduleName: string,
      userId: string,
    ): Promise<number> {
      mutationEpoch += 1;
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

    async list<T>(
      query: ModuleDataQuery,
    ): Promise<ModuleDataListPage<T>> {
      const now = new Date();
      const keyFilter =
        query.prefix !== undefined
          ? { startsWith: query.prefix }
          : query.key !== undefined
            ? query.key
            : undefined;
      const limit = normalizeLimit(query.limit);
      const rows = await prisma.moduleData.findMany({
        where: {
          ...(query.scope !== undefined ? { scope: query.scope } : {}),
          ...(query.guildId !== undefined ? { guildId: query.guildId } : {}),
          moduleName: query.moduleName,
          ...(query.targetId !== undefined ? { targetId: query.targetId } : {}),
          ...(keyFilter !== undefined ? { key: keyFilter } : {}),
          ...(query.after !== undefined ? { id: { gt: query.after.id } } : {}),
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
        },
        orderBy: { id: "asc" },
        take: limit + 1,
        select: {
          id: true,
          scope: true,
          guildId: true,
          moduleName: true,
          targetId: true,
          key: true,
          value: true,
          expiresAt: true,
        },
      });
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      if (hasMore) {
        recordSaturation(query.moduleName, limit);
      }
      return {
        hasMore,
        rows: page.map((row) => ({
          id: row.id,
          scope: row.scope as ModuleDataScope,
          guildId: row.guildId,
          moduleName: row.moduleName,
          targetId: row.targetId,
          key: row.key,
          value: row.value as T,
          expiresAt: row.expiresAt,
        })),
      };
    },

    async incr(
      guildId: string | null,
      moduleName: string,
      targetId: string,
      key: string,
      delta = 1,
      options?: ModuleDataSetOptions,
    ): Promise<number> {
      if (!Number.isFinite(delta)) {
        throw new RangeError(
          `incr delta must be a finite number, got ${delta}`,
        );
      }
      if (options?.ttlMs !== undefined && !Number.isFinite(options.ttlMs)) {
        throw new RangeError(
          `incr ttlMs must be a finite number, got ${options.ttlMs}`,
        );
      }
      mutationEpoch += 1;
      const step = Math.trunc(delta);
      const expiresAt =
        options?.ttlMs === undefined
          ? null
          : new Date(Date.now() + Math.max(1, options.ttlMs));
      const scope = moduleDataScopeFor(guildId, targetId);
      const rows = await prisma.$queryRaw<Array<{ value: bigint }>>(
        Prisma.sql`
          INSERT INTO "module_data" (
            "id", "scope", "guild_id", "module_name", "target_id", "key",
            "value", "expires_at", "created_at", "updated_at"
          )
          VALUES (
            ${randomUUID()}, ${scope}::"module_data_scope", ${guildId},
            ${moduleName}, ${targetId}, ${key},
            to_jsonb(${step}::bigint), ${expiresAt}::timestamp, NOW(), NOW()
          )
          ${conflictTarget(guildId)}
          DO UPDATE SET
            "value" = to_jsonb(
              CASE
                WHEN module_data.expires_at IS NOT NULL AND module_data.expires_at <= NOW()
                THEN ${step}::bigint
                ELSE COALESCE(NULLIF(module_data.value #>> '{}', '')::bigint, 0) + ${step}::bigint
              END
            ),
            "expires_at" = CASE
              WHEN ${expiresAt !== null} THEN ${expiresAt}::timestamp
              WHEN module_data.expires_at IS NOT NULL AND module_data.expires_at <= NOW() THEN NULL
              ELSE module_data.expires_at
            END,
            "updated_at" = NOW()
          RETURNING ("value" #>> '{}')::bigint AS "value"
        `,
      );
      invalidateL1Key(guildId, moduleName, targetId, key);
      await dropCache(guildId, moduleName, targetId, [key]);
      return Number(rows[0]?.value ?? 0);
    },

    async incrBounded(
      guildId: string | null,
      moduleName: string,
      targetId: string,
      key: string,
      delta: number,
      bounds: ModuleDataIncrBounds,
    ): Promise<{ ok: boolean; value: number }> {
      if (!Number.isFinite(delta)) {
        throw new RangeError(
          `incrBounded delta must be a finite number, got ${delta}`,
        );
      }
      if (bounds.ttlMs !== undefined && !Number.isFinite(bounds.ttlMs)) {
        throw new RangeError(
          `incrBounded ttlMs must be a finite number, got ${bounds.ttlMs}`,
        );
      }
      mutationEpoch += 1;
      const step = Math.trunc(delta);
      const minBound = bounds.min ?? null;
      const maxBound = bounds.max ?? null;
      const expiresAt =
        bounds.ttlMs === undefined
          ? null
          : new Date(Date.now() + Math.max(1, bounds.ttlMs));
      const canInsert =
        (minBound === null || step >= minBound) &&
        (maxBound === null || step <= maxBound);
      const scope = moduleDataScopeFor(guildId, targetId);
      const withinBounds = Prisma.sql`
        (
          ${minBound}::numeric IS NULL OR (
            CASE
              WHEN module_data.expires_at IS NOT NULL AND module_data.expires_at <= NOW()
              THEN ${step}::numeric
              ELSE COALESCE(NULLIF(module_data.value #>> '{}', '')::numeric, 0) + ${step}::numeric
            END
          ) >= ${minBound}::numeric
        )
        AND (
          ${maxBound}::numeric IS NULL OR (
            CASE
              WHEN module_data.expires_at IS NOT NULL AND module_data.expires_at <= NOW()
              THEN ${step}::numeric
              ELSE COALESCE(NULLIF(module_data.value #>> '{}', '')::numeric, 0) + ${step}::numeric
            END
          ) <= ${maxBound}::numeric
        )
      `;

      const rows = canInsert
        ? await prisma.$queryRaw<Array<{ value: unknown }>>(Prisma.sql`
            INSERT INTO "module_data" (
              "id", "scope", "guild_id", "module_name", "target_id", "key",
              "value", "expires_at", "created_at", "updated_at"
            )
            VALUES (
              ${randomUUID()}, ${scope}::"module_data_scope", ${guildId},
              ${moduleName}, ${targetId}, ${key},
              to_jsonb(${step}::numeric), ${expiresAt}::timestamp, NOW(), NOW()
            )
            ${conflictTarget(guildId)}
            DO UPDATE SET
              "value" = to_jsonb(
                CASE
                  WHEN module_data.expires_at IS NOT NULL AND module_data.expires_at <= NOW()
                  THEN ${step}::numeric
                  ELSE COALESCE(NULLIF(module_data.value #>> '{}', '')::numeric, 0) + ${step}::numeric
                END
              ),
              "expires_at" = CASE
                WHEN ${expiresAt !== null} THEN ${expiresAt}::timestamp
                WHEN module_data.expires_at IS NOT NULL AND module_data.expires_at <= NOW() THEN NULL
                ELSE module_data.expires_at
              END,
              "updated_at" = NOW()
            WHERE ${withinBounds}
            RETURNING ("value" #>> '{}')::numeric AS "value"
          `)
        : await prisma.$queryRaw<Array<{ value: unknown }>>(Prisma.sql`
            UPDATE "module_data"
            SET "value" = to_jsonb(
              CASE
                WHEN module_data.expires_at IS NOT NULL AND module_data.expires_at <= NOW()
                THEN ${step}::numeric
                ELSE COALESCE(NULLIF(module_data.value #>> '{}', '')::numeric, 0) + ${step}::numeric
              END
            ),
            "expires_at" = CASE
              WHEN ${expiresAt !== null} THEN ${expiresAt}::timestamp
              WHEN module_data.expires_at IS NOT NULL AND module_data.expires_at <= NOW() THEN NULL
              ELSE module_data.expires_at
            END,
            "updated_at" = NOW()
            WHERE ${guildPredicate(guildId)}
              AND "module_name" = ${moduleName}
              AND "target_id" = ${targetId}
              AND "key" = ${key}
              AND ${withinBounds}
            RETURNING ("value" #>> '{}')::numeric AS "value"
          `);

      const row = rows[0];
      if (!row) {
        const current = await readRow(guildId, moduleName, targetId, key);
        const currentVal =
          current &&
          (current.expiresAt === null ||
            current.expiresAt.getTime() > Date.now())
            ? Number(current.value ?? 0)
            : 0;
        return {
          ok: false,
          value: Number.isFinite(currentVal) ? currentVal : 0,
        };
      }

      invalidateL1Key(guildId, moduleName, targetId, key);
      await dropCache(guildId, moduleName, targetId, [key]);
      return { ok: true, value: Number(row.value) };
    },

    async count(
      guildId: string | null,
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

    async sweepExpired(options: ModuleDataSweepOptions = {}): Promise<number> {
      const retentionMs = options.retentionMs ?? ExpiredRetentionMs;
      const batchSize = Math.max(
        1,
        Math.trunc(options.batchSize ?? SweepBatchSize),
      );
      const maxBatches = Math.max(
        1,
        Math.trunc(options.maxBatches ?? SweepMaxBatches),
      );
      const cutoff = new Date(Date.now() - retentionMs);
      let total = 0;
      for (let batch = 0; batch < maxBatches; batch++) {
        const deleted = await prisma.$executeRaw(Prisma.sql`
          DELETE FROM "module_data"
          WHERE "id" IN (
            SELECT "id" FROM "module_data"
            WHERE "expires_at" IS NOT NULL AND "expires_at" < ${cutoff}
            ORDER BY "expires_at"
            LIMIT ${batchSize}
          )
        `);
        total += deleted;
        if (deleted < batchSize) break;
      }
      return total;
    },
  };
}
