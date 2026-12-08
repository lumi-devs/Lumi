import type { CacheFacade } from "@lumi/db";
import type { ModuleLockService, ModuleServices } from "./types.js";

export function createLocalLocks(): ModuleLockService {
  return {
    distributed: false,
    takeLock: async () => null,
    setNx: async () => true,
    getString: async () => null,
  };
}

export function createModuleLocks(cache: CacheFacade): ModuleLockService {
  return {
    distributed: cache.distributed,
    takeLock: (key, ttlMs) => cache.takeLock(key, ttlMs),
    setNx: (key, value, ttlMs) => cache.setNx(key, value, ttlMs),
    getString: (key) => cache.getString(key),
  };
}

export type LockRelease = () => Promise<void>;

const LocalLocks = new Map<string, Promise<void>>();

async function acquireLocal(key: string): Promise<LockRelease> {
  const previous = LocalLocks.get(key) ?? Promise.resolve();
  const { promise: current, resolve: release } = Promise.withResolvers<void>();
  const settled = previous.catch(() => undefined);
  const tail = settled.then(() => current);
  LocalLocks.set(key, tail);
  await settled;
  return async () => {
    release();
    if (LocalLocks.get(key) === tail) LocalLocks.delete(key);
  };
}

export interface KeyLockOptions {
  deadlineMs?: number;
  lockTtlMs?: number;
  pollMs?: number;
}

export async function withKeyLock<T>(
  services: ModuleServices,
  key: string,
  task: () => Promise<T>,
  options: KeyLockOptions = {},
): Promise<T> {
  const { deadlineMs = 5_000, lockTtlMs = 30_000, pollMs = 20 } = options;
  const releaseLocal = await acquireLocal(key);
  try {
    const locks = services?.locks;
    if (!locks?.distributed) return await task();

    const deadline = Date.now() + deadlineMs;
    let release: LockRelease | null = null;
    while (!release && Date.now() < deadline) {
      release = await locks.takeLock(key, lockTtlMs).catch(() => null);
      if (!release) {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, pollMs);
        await promise;
      }
    }
    if (!release) {
      throw new Error(
        `Failed to acquire distributed lock for "${key}" within ${deadlineMs}ms`,
      );
    }
    try {
      return await task();
    } finally {
      if (release) await release().catch(() => undefined);
    }
  } finally {
    await releaseLocal();
  }
}

export async function tryKeyLock(
  services: ModuleServices,
  key: string,
  ttlMs: number,
): Promise<LockRelease | null> {
  if (services?.locks?.distributed) {
    return services.locks.takeLock(key, ttlMs).catch(() => null);
  }
  if (LocalLocks.has(key)) return null;
  return acquireLocal(key);
}

export type TryKeyLockResult<T> =
  { acquired: true; result: T } | { acquired: false };

/**
 * Attempts a non-blocking key lock and runs `fn` if acquired, guaranteeing lock
 * release in a `finally` block.
 */
export async function withTryKeyLock<T>(
  services: ModuleServices,
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<TryKeyLockResult<T>> {
  const release = await tryKeyLock(services, key, ttlMs);
  if (!release) {
    return { acquired: false };
  }
  try {
    const result = await fn();
    return { acquired: true, result };
  } finally {
    await release().catch(() => undefined);
  }
}

interface CoalescedSlot<I, R> {
  input: I;
  fn: (latestInput: I) => Promise<R>;
  services: ModuleServices | undefined;
  ttlMs: number | undefined;
  promise: Promise<R>;
  resolve: (value: R) => void;
  reject: (reason: unknown) => void;
}

interface CoalescedFlight<I, R> {
  pending: CoalescedSlot<I, R> | null;
}

const CoalescedFlights = new Map<string, CoalescedFlight<unknown, unknown>>();

async function executeCoalesced<I, R>(
  key: string,
  input: I,
  fn: (latestInput: I) => Promise<R>,
  services?: ModuleServices,
  ttlMs?: number,
): Promise<R> {
  if (services) {
    return withKeyLock(
      services,
      key,
      () => fn(input),
      ttlMs !== undefined ? { lockTtlMs: ttlMs } : undefined,
    );
  }
  return fn(input);
}

/**
 * Single-slot in-flight coalescing per `key`: if a call is already running,
 * concurrent callers coalesce into a single pending slot where the latest
 * input wins, optionally serialized with `withKeyLock` when `services` is
 * provided.
 */
export function withCoalescedKeyLock<I, R>(
  key: string,
  input: I,
  fn: (latestInput: I) => Promise<R>,
  services?: ModuleServices,
  ttlMs?: number,
): Promise<R> {
  const existing = CoalescedFlights.get(key) as
    CoalescedFlight<I, R> | undefined;
  if (existing) {
    if (existing.pending) {
      existing.pending.input = input;
      existing.pending.fn = fn;
      existing.pending.services = services;
      existing.pending.ttlMs = ttlMs;
      return existing.pending.promise;
    }
    const { promise, resolve, reject } = Promise.withResolvers<R>();
    existing.pending = {
      input,
      fn,
      services,
      ttlMs,
      promise,
      resolve,
      reject,
    };
    return promise;
  }

  const flight: CoalescedFlight<I, R> = { pending: null };
  CoalescedFlights.set(key, flight as CoalescedFlight<unknown, unknown>);

  const first = executeCoalesced(key, input, fn, services, ttlMs);

  void (async () => {
    try {
      await first.catch(() => undefined);
      while (flight.pending) {
        const next = flight.pending;
        flight.pending = null;
        try {
          const result = await executeCoalesced(
            key,
            next.input,
            next.fn,
            next.services,
            next.ttlMs,
          );
          next.resolve(result);
        } catch (error) {
          next.reject(error);
        }
      }
    } finally {
      if (CoalescedFlights.get(key) === flight) {
        CoalescedFlights.delete(key);
      }
    }
  })();

  return first;
}

export interface CooldownClaimResult {
  ok: boolean;
  remainingMs: number;
  expiresAt: number;
}

const MaxLocalCooldowns = 4096;
const LocalCooldowns = new Map<string, number>();

function pruneLocalCooldowns(now: number): void {
  for (const [k, exp] of LocalCooldowns) {
    if (exp <= now) {
      LocalCooldowns.delete(k);
    }
  }
  while (LocalCooldowns.size >= MaxLocalCooldowns) {
    const oldest = LocalCooldowns.keys().next().value;
    if (oldest === undefined) break;
    LocalCooldowns.delete(oldest);
  }
}

function claimLocalCooldown(key: string, ttlMs: number): CooldownClaimResult {
  const now = Date.now();
  const existing = LocalCooldowns.get(key);
  if (existing !== undefined && existing > now) {
    return {
      ok: false,
      remainingMs: existing - now,
      expiresAt: existing,
    };
  }
  if (LocalCooldowns.size >= MaxLocalCooldowns) {
    pruneLocalCooldowns(now);
  }
  const expiresAt = now + ttlMs;
  LocalCooldowns.set(key, expiresAt);
  return {
    ok: true,
    remainingMs: 0,
    expiresAt,
  };
}

/**
 * Claims a cooldown key for `ttlMs` using distributed `setNx`/`getString`
 * when available, with a bounded in-memory fallback.
 */
export async function claimCooldown(
  services: ModuleServices,
  key: string,
  ttlMs: number,
): Promise<CooldownClaimResult> {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    return { ok: true, remainingMs: 0, expiresAt: Date.now() };
  }

  const cache = services?.locks;
  if (cache?.distributed) {
    const now = Date.now();
    const expiresAt = now + ttlMs;
    try {
      const acquired = await cache.setNx(key, String(expiresAt), ttlMs);
      if (acquired) {
        return { ok: true, remainingMs: 0, expiresAt };
      }
      const raw = await cache.getString(key).catch(() => null);
      if (raw === null) {
        const retryNow = Date.now();
        const retryExpiresAt = retryNow + ttlMs;
        const reacquired = await cache.setNx(
          key,
          String(retryExpiresAt),
          ttlMs,
        );
        if (reacquired) {
          return { ok: true, remainingMs: 0, expiresAt: retryExpiresAt };
        }
        const retryRaw = await cache.getString(key).catch(() => null);
        const retryParsed = retryRaw !== null ? Number(retryRaw) : Number.NaN;
        if (Number.isFinite(retryParsed) && retryParsed > retryNow) {
          return {
            ok: false,
            remainingMs: retryParsed - retryNow,
            expiresAt: retryParsed,
          };
        }
        return { ok: false, remainingMs: 0, expiresAt: retryNow };
      }
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > now) {
        return {
          ok: false,
          remainingMs: parsed - now,
          expiresAt: parsed,
        };
      }
      return { ok: false, remainingMs: 0, expiresAt: now };
    } catch {
      return claimLocalCooldown(key, ttlMs);
    }
  }

  return claimLocalCooldown(key, ttlMs);
}
