import {
  type ModuleServices,
  type TaskDefinition,
  withTryKeyLock,
} from "@lumi/module-kit";
import {
  fetchMember,
  RoleSelectionLockTtlMs,
  roleMenuLockKey,
} from "./service.js";

interface TempRoleRow {
  readonly id: string;
  readonly guildId: string;
  readonly userId: string;
  readonly roleId: string;
  readonly groupId: string;
  readonly expiresAt: Date;
}

async function removeExpiredRole(
  services: ModuleServices,
  row: TempRoleRow,
  now: Date,
): Promise<void> {
  const claimed = await services.db.roleMenus
    .claimExpiredTempRole(row.id, now)
    .catch(() => ({ count: 0 }));
  if (claimed.count === 0) return;

  const guild =
    services.client.guilds.cache.get(row.guildId) ??
    (await services.client.guilds.fetch(row.guildId).catch(() => null));
  if (!guild) return;

  const member = await fetchMember(guild, row.userId);
  if (!member) return;
  if (!member.roles.cache.has(row.roleId)) return;

  await member.roles
    .remove(row.roleId, "Temporary role menu expired")
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.(
        "role menu temp role removal failed",
        {
          guildId: row.guildId,
          userId: row.userId,
          roleId: row.roleId,
          error,
        },
      );
    });
}

async function sweepAllGuilds(
  services: ModuleServices,
  now: Date,
): Promise<void> {
  let rows: TempRoleRow[];
  try {
    rows = await services.db.roleMenus.listExpiredTempRoles(now);
  } catch (error) {
    services.observability?.logger?.warn?.("role menu temp role sweep failed", {
      error,
    });
    return;
  }

  for (const row of rows) {
    const locked = await withTryKeyLock(
      services,
      roleMenuLockKey(row.guildId, row.userId, row.groupId),
      RoleSelectionLockTtlMs,
      () => removeExpiredRole(services, row, now),
    );
    if (!locked.acquired) continue;
  }
}

export const tempRoleSweep: TaskDefinition = {
  name: "temp-role-sweep",
  cron: "*/1 * * * *",
  async handler(services) {
    await sweepAllGuilds(services, new Date());
  },
};
