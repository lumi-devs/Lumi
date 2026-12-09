import { type ModuleServices, withKeyLock } from "@lumi/module-kit";
import { addMemberRoles, fetchMember } from "../../shared/roles.js";
import { AutoroleModuleName, getAutoroleConfig } from "./config.js";
import {
  choosePendingAssignAt,
  mergePendingRoleIds,
  nextRetryAt,
  resolveAssignAt,
  selectRolesToAssign,
  shouldDropPending,
} from "./logic.js";

export interface PendingAutorole {
  readonly id: string;
  readonly guildId: string;
  readonly userId: string;
  readonly roleIds: readonly string[];
  readonly assignAt: Date;
  readonly nextAttemptAt: Date;
  readonly attempts: number;
}

export interface EnqueueAutoroleInput {
  readonly guildId: string;
  readonly userId: string;
  readonly roleIds: readonly string[];
  readonly delaySeconds: number;
  readonly nowMs?: number;
}

const PausedRetryMs = 3_600_000;

export async function enqueueAutorole(
  services: ModuleServices,
  input: EnqueueAutoroleInput,
): Promise<PendingAutorole | null> {
  if (input.roleIds.length === 0) return null;
  const nowMs = input.nowMs ?? Date.now();
  const assignAt = resolveAssignAt(nowMs, input.delaySeconds);
  return withKeyLock(
    services,
    `autorole:enqueue:${input.guildId}:${input.userId}`,
    async () => {
      const existing = await services.db.roles.autorole.findByUser(
        input.guildId,
        input.userId,
      );
      const roleIds = existing
        ? mergePendingRoleIds(existing.roleIds ?? [], input.roleIds)
        : [...new Set(input.roleIds)];
      const mergedAssignAt = existing
        ? choosePendingAssignAt(new Date(existing.assignAt), assignAt)
        : assignAt;

      return services.db.roles.autorole.upsertPending({
        guildId: input.guildId,
        userId: input.userId,
        roleIds,
        assignAt: mergedAssignAt,
        nextAttemptAt: mergedAssignAt,
      });
    },
  );
}

export async function countPendingAutoroles(
  services: ModuleServices,
  guildId: string,
): Promise<number> {
  return services.db.roles.autorole.count(guildId);
}

export async function cancelPendingAutoroles(
  services: ModuleServices,
  guildId: string,
  userId?: string,
): Promise<number> {
  return services.db.roles.autorole.cancel(guildId, userId);
}

export async function releasePendingAutoroles(
  services: ModuleServices,
  guildId: string,
  nowMs = Date.now(),
): Promise<void> {
  await services.db.roles.autorole.release(guildId, new Date(nowMs));
}

export interface ProcessAutoroleOptions {
  readonly guildId?: string;
  readonly userId?: string;
  readonly force?: boolean;
  readonly nowMs?: number;
  readonly limit?: number;
}

export interface ProcessAutoroleResult {
  readonly processed: number;
  readonly failed: number;
}

export async function processPendingAutoroles(
  services: ModuleServices,
  options: ProcessAutoroleOptions = {},
): Promise<ProcessAutoroleResult> {
  const nowMs = options.nowMs ?? Date.now();
  const pending: PendingAutorole[] =
    await services.db.roles.autorole.listDue(nowMs, options.limit ?? 200, {
      guildId: options.guildId,
      userId: options.userId,
    });

  let processed = 0;
  let failed = 0;
  for (const row of pending) {
    if (!services.modules.isEnabled(row.guildId, AutoroleModuleName)) {
      await services.db.roles.autorole.deletePending(row.id);
      continue;
    }

    const guild = services.client.guilds.cache.get(row.guildId);
    if (!guild) {
      await services.db.roles.autorole.deletePending(row.id);
      failed += 1;
      continue;
    }

    const config = await getAutoroleConfig(services, row.guildId);
    if (config.paused && options.force !== true) {
      await services.db.roles.autorole.defer(
        row.id,
        new Date(nowMs + PausedRetryMs),
      );
      continue;
    }

    const member = await fetchMember(guild, row.userId);
    if (!member) {
      await services.db.roles.autorole.deletePending(row.id);
      failed += 1;
      continue;
    }

    const roleIds = selectRolesToAssign(row.roleIds, [
      ...member.roles.cache.keys(),
    ]);
    if (roleIds.length === 0) {
      await services.db.roles.autorole.deletePending(row.id);
      continue;
    }

    const result = await addMemberRoles(
      services,
      guild,
      member,
      roleIds,
      "Autorole",
    );
    if (result.failed.length === 0) {
      await services.db.roles.autorole.deletePending(row.id);
      processed += 1;
      continue;
    }

    const attempts = row.attempts + 1;
    failed += 1;
    if (shouldDropPending(attempts)) {
      await services.db.roles.autorole.deletePending(row.id);
      services.observability.logger.warn(
        "[autorole] dropped a pending assignment after repeated failures",
        {
          guildId: row.guildId,
          userId: row.userId,
          roleIds: result.failed,
          attempts,
        },
      );
      continue;
    }
    await services.db.roles.autorole.recordAttempt(row.id, {
      attempts,
      nextAttemptAt: nextRetryAt(nowMs, attempts),
    });
  }

  return { processed, failed };
}
