import type { ModuleServices } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import { z } from "zod";
import { securityKey } from "../../shared/security.js";

const ModuleNamePattern = /^[a-z][a-z0-9-]*$/;

export const PanicConfigSchema = z.object({
  durationMinutes: z.number().int().min(1).max(1440).default(30),
  notifyOwners: z.boolean().default(true),
  lockedModules: z
    .array(z.string().regex(ModuleNamePattern))
    .max(20)
    .default(["mod"]),
});

export type PanicConfig = z.infer<typeof PanicConfigSchema>;

const StateRetentionSeconds = 300;

export interface LockdownState {
  until: number;
  startedAt: number;
  reason: string;
  by: string;
  lockedModules: string[];
}

export interface EngageLockdownInput {
  minutes: number;
  reason: string;
  by: string;
  lockedModules: readonly string[];
}

const localStates = new Map<string, LockdownState>();

export function clearLocalLockdownStates(): void {
  localStates.clear();
}

export function panicKey(guildId: string): string {
  return securityKey("panic", guildId);
}

function moduleLockKey(guildId: string, moduleName: string): string {
  return ["lumi", "lock", "module", guildId, moduleName].join(":");
}

function isActive(state: LockdownState | null): state is LockdownState {
  return state !== null && state.until > Date.now();
}

async function writeState(
  services: ModuleServices,
  guildId: string,
  state: LockdownState,
): Promise<void> {
  localStates.set(guildId, state);
  const remaining = Math.max(
    1,
    Math.ceil((state.until - Date.now()) / 1000) + StateRetentionSeconds,
  );
  await Promise.all([
    services.db.cache
      .set(panicKey(guildId), state, remaining * 1000)
      .catch((error: unknown) => {
        services.observability?.logger?.warn?.("panic state write failed", {
          guildId,
          error: errorMessage(error),
        });
      }),
    ...state.lockedModules.map((moduleName) =>
      services.db.cache
        .setString(moduleLockKey(guildId, moduleName), "1", remaining * 1000)
        .catch((error: unknown) => {
          services.observability?.logger?.warn?.(
            "panic module lock write failed",
            { guildId, moduleName, error: errorMessage(error) },
          );
        }),
    ),
  ]);
}

export async function readLockdown(
  services: ModuleServices,
  guildId: string,
): Promise<LockdownState | null> {
  try {
    const remote = await services.db.cache.get<LockdownState>(
      panicKey(guildId),
    );
    if (isActive(remote)) {
      localStates.set(guildId, remote);
      return remote;
    }
    localStates.delete(guildId);
    return null;
  } catch {
    const local = localStates.get(guildId) ?? null;
    if (isActive(local)) return local;
    if (local) localStates.delete(guildId);
    return null;
  }
}

export async function engageLockdown(
  services: ModuleServices,
  guildId: string,
  input: EngageLockdownInput,
): Promise<LockdownState | null> {
  const existing = await readLockdown(services, guildId);
  if (existing) return null;
  const now = Date.now();
  const state: LockdownState = {
    until: now + Math.max(1, input.minutes) * 60_000,
    startedAt: now,
    reason: input.reason,
    by: input.by,
    lockedModules: [...new Set(input.lockedModules)],
  };
  await writeState(services, guildId, state);
  return state;
}

export async function endLockdown(
  services: ModuleServices,
  guildId: string,
): Promise<void> {
  const lockedModules = await lockedModulesFor(services, guildId);
  localStates.delete(guildId);
  await Promise.all([
    services.db.cache.del(panicKey(guildId)).catch((error: unknown) => {
      services.observability?.logger?.warn?.("panic state delete failed", {
        guildId,
        error: errorMessage(error),
      });
    }),
    ...lockedModules.map((moduleName) =>
      services.db.cache
        .del(moduleLockKey(guildId, moduleName))
        .catch((error: unknown) => {
          services.observability?.logger?.warn?.(
            "panic module lock delete failed",
            { guildId, moduleName, error: errorMessage(error) },
          );
        }),
    ),
  ]);
}

async function lockedModulesFor(
  services: ModuleServices,
  guildId: string,
): Promise<string[]> {
  const remote = await services.db.cache
    .get<LockdownState>(panicKey(guildId))
    .catch(() => null);
  const state = remote ?? localStates.get(guildId) ?? null;
  return state?.lockedModules ?? [];
}

export async function expireIfDue(
  services: ModuleServices,
  guildId: string,
): Promise<boolean> {
  const remote = await services.db.cache
    .get<LockdownState>(panicKey(guildId))
    .catch(() => null);
  const state = remote ?? localStates.get(guildId) ?? null;
  if (!state || state.until > Date.now()) return false;
  await endLockdown(services, guildId);
  return true;
}
