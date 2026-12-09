import type { ModuleLockService } from "@lumi/module-kit";

interface Expiring<T> {
  value: T;
  expiresAt: number;
}

function pruneExpired<T>(map: Map<string, Expiring<T>>): void {
  const now = Date.now();
  for (const [key, entry] of map) {
    if (entry.expiresAt <= now) map.delete(key);
  }
}

export function createInMemoryLockService(): ModuleLockService {
  const locks = new Map<string, Expiring<symbol>>();
  const strings = new Map<string, Expiring<string>>();

  return {
    async takeLock(key, ttlMs) {
      pruneExpired(locks);
      if (locks.has(key)) return null;
      const token = Symbol("lock");
      locks.set(key, { value: token, expiresAt: Date.now() + ttlMs });
      return async () => {
        if (locks.get(key)?.value === token) locks.delete(key);
      };
    },
    async setNx(key, value, ttlMs) {
      pruneExpired(strings);
      if (strings.has(key)) return false;
      strings.set(key, { value, expiresAt: Date.now() + ttlMs });
      return true;
    },
    async getString(key) {
      pruneExpired(strings);
      return strings.get(key)?.value ?? null;
    },
  };
}
