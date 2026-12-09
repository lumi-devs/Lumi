import type { ModuleServices } from "@lumi/module-kit";
import { StickySnapshotKey } from "./config.js";
import { isSnapshotExpired } from "./logic.js";

export interface StickySnapshot {
  readonly roleIds: readonly string[];
  readonly capturedAt: number;
  readonly expiresAt: number;
}

function isSnapshot(value: unknown): value is StickySnapshot {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    Array.isArray(record.roleIds) &&
    record.roleIds.every((roleId) => typeof roleId === "string") &&
    typeof record.capturedAt === "number" &&
    typeof record.expiresAt === "number"
  );
}

export async function saveStickySnapshot(
  services: ModuleServices,
  input: {
    readonly guildId: string;
    readonly userId: string;
    readonly roleIds: readonly string[];
    readonly capturedAt: number;
    readonly ttlMs: number;
  },
): Promise<void> {
  const snapshot: StickySnapshot = {
    roleIds: input.roleIds,
    capturedAt: input.capturedAt,
    expiresAt: input.capturedAt + input.ttlMs,
  };
  await services.data
    .member(input.guildId, input.userId)
    .set(StickySnapshotKey, snapshot, { ttlMs: input.ttlMs });
}

export async function loadStickySnapshot(
  services: ModuleServices,
  guildId: string,
  userId: string,
  nowMs: number = Date.now(),
): Promise<StickySnapshot | null> {
  const accessor = services.data.member(guildId, userId);
  const stored = await accessor.get<unknown>(StickySnapshotKey);
  if (stored === null) return null;

  if (!isSnapshot(stored)) {
    services.observability?.logger?.warn?.(
      "[stickyroles] discarded a malformed snapshot",
      { guildId, userId },
    );
    await accessor.delete(StickySnapshotKey).catch(() => undefined);
    return null;
  }

  const ttlMs = stored.expiresAt - stored.capturedAt;
  if (ttlMs <= 0 || isSnapshotExpired(stored.capturedAt, ttlMs, nowMs)) {
    await accessor.delete(StickySnapshotKey).catch(() => undefined);
    return null;
  }

  return stored;
}

export async function pruneSnapshotRoles(
  services: ModuleServices,
  guildId: string,
  userId: string,
  snapshot: StickySnapshot,
  removedRoleIds: readonly string[],
): Promise<StickySnapshot> {
  const removed = new Set(removedRoleIds);
  const roleIds = snapshot.roleIds.filter((roleId) => !removed.has(roleId));
  const pruned: StickySnapshot = { ...snapshot, roleIds };
  if (roleIds.length === 0) {
    await deleteStickySnapshot(services, guildId, userId);
    return pruned;
  }

  const remainingTtlMs = Math.max(1, snapshot.expiresAt - Date.now());
  await services.data
    .member(guildId, userId)
    .set(StickySnapshotKey, pruned, { ttlMs: remainingTtlMs });
  return pruned;
}

export async function deleteStickySnapshot(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<boolean> {
  return services.data
    .member(guildId, userId)
    .delete(StickySnapshotKey)
    .catch(() => false);
}
