import { errorMessage } from "@lumi/foundation";
import type { ModuleServices } from "@lumi/module-kit";

const localLocks = new Map<string, number>();
const RetryDelayMs = 25;

export type LockResult<T> =
  { ok: true; value: T } | { ok: false; reason: "busy" | "unavailable" };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isLocalLockActive(key: string): boolean {
  const expiresAt = localLocks.get(key);
  if (expiresAt === undefined) return false;
  if (Date.now() >= expiresAt) {
    localLocks.delete(key);
    return false;
  }
  return true;
}

export async function tryWithLock<T>(
  services: ModuleServices,
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  waitMs = 0,
): Promise<LockResult<T>> {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError("Lock ttlMs must be a positive finite number.");
  }

  const deadline = Date.now() + Math.max(0, waitMs);

  for (;;) {
    while (isLocalLockActive(key)) {
      if (Date.now() >= deadline) return { ok: false, reason: "busy" };
      await sleep(RetryDelayMs);
    }

    const expiresAt = Date.now() + ttlMs;
    localLocks.set(key, expiresAt);
    let acquiredLocal = true;
    let release: (() => Promise<void>) | null = null;
    try {
      try {
        if (services.helpers.cache.distributed) {
          try {
            release = await services.helpers.cache.takeLock(key, ttlMs);
          } catch (error) {
            services.observability?.logger?.warn?.(
              "operation lock unavailable",
              {
                key,
                error: errorMessage(error),
              },
            );
            return { ok: false, reason: "unavailable" };
          }
          if (!release) {
            if (localLocks.get(key) === expiresAt) localLocks.delete(key);
            acquiredLocal = false;
            if (Date.now() >= deadline) return { ok: false, reason: "busy" };
            await sleep(RetryDelayMs);
            continue;
          }
        }
        return { ok: true, value: await fn() };
      } finally {
        if (release) await release().catch(() => undefined);
      }
    } finally {
      if (acquiredLocal && localLocks.get(key) === expiresAt) {
        localLocks.delete(key);
      }
    }
  }
}
