import type { CacheFacade } from "@lumi/db";
import type { ModuleLockService, ModuleServices } from "./types.js";

export function createModuleLocks(cache: CacheFacade): ModuleLockService {
  return {
    takeLock: (key, ttlMs) => cache.takeLock(key, ttlMs),
    setNx: (key, value, ttlMs) => cache.setNx(key, value, ttlMs),
    getString: (key) => cache.getString(key),
  };
}

type LockRelease = () => Promise<void>;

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
  const deadline = Date.now() + deadlineMs;
  let release: LockRelease | null = null;
  while (!release && Date.now() < deadline) {
    release = await services.locks.takeLock(key, lockTtlMs);
    if (!release) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, Math.min(pollMs, remaining));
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
    await release();
  }
}

export async function tryKeyLock(
  services: ModuleServices,
  key: string,
  ttlMs: number,
): Promise<LockRelease | null> {
  return services.locks.takeLock(key, ttlMs);
}

export type TryKeyLockResult<T> =
  { acquired: true; result: T } | { acquired: false };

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
    await release();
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

async function readCooldownClaim(
  locks: ModuleLockService,
  key: string,
  ttlMs: number,
  now: number,
): Promise<CooldownClaimResult> {
  const raw = await locks.getString(key);
  if (raw === null) {
    const retryExpiresAt = Date.now() + ttlMs;
    if (await locks.setNx(key, String(retryExpiresAt), ttlMs)) {
      return { ok: true, remainingMs: 0, expiresAt: retryExpiresAt };
    }
    const retryRaw = await locks.getString(key);
    const retryParsed = retryRaw !== null ? Number(retryRaw) : Number.NaN;
    if (Number.isFinite(retryParsed) && retryParsed > now) {
      return {
        ok: false,
        remainingMs: retryParsed - now,
        expiresAt: retryParsed,
      };
    }
    return { ok: false, remainingMs: 0, expiresAt: now };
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
}

export async function claimCooldown(
  services: ModuleServices,
  key: string,
  ttlMs: number,
): Promise<CooldownClaimResult> {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    return { ok: true, remainingMs: 0, expiresAt: Date.now() };
  }

  const locks = services.locks;
  const now = Date.now();
  const expiresAt = now + ttlMs;
  if (await locks.setNx(key, String(expiresAt), ttlMs)) {
    return { ok: true, remainingMs: 0, expiresAt };
  }
  return readCooldownClaim(locks, key, ttlMs, now);
}
