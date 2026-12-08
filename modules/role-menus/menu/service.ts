import { type ModuleServices, withTryKeyLock } from "@lumi/module-kit";
import type { Guild, GuildMember, Role } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import { botMember } from "../../shared/roles.js";
import {
  planReplace,
  planSelection,
  type RoleMenuRules,
  type SelectionMode,
  tempRoleExpiry,
} from "./selection.js";
import { groupMode, type MenuGroup, type MenuOption } from "./ui.js";

export interface GroupRecord extends MenuGroup {
  readonly options: MenuOption[];
}

export type ApplyResult =
  | {
      readonly ok: true;
      readonly addedRoleIds: readonly string[];
      readonly removedRoleIds: readonly string[];
      readonly refreshedRoleIds: readonly string[];
      readonly changed: boolean;
      readonly temporary: boolean;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

const GroupCachePrefix = "role-menus:group:";
const PositiveCacheTtlMs = 60_000;
const NegativeCacheTtlMs = 30_000;
const NullCacheSentinel = "__null__";

export const RoleSelectionLockTtlMs = 15_000;

export function roleMenuLockKey(
  guildId: string,
  userId: string,
  groupId: string,
): string {
  return `role-menu:${guildId}:${userId}:${groupId}`;
}

function groupCacheKey(guildId: string, groupId: string): string {
  return `${GroupCachePrefix}${guildId}:${groupId}`;
}

async function cachedRecord<T>(
  services: ModuleServices,
  key: string,
  loader: () => Promise<T | null>,
): Promise<T | null> {
  const cache = services.db.cache;
  if (cache?.distributed) {
    try {
      const raw = await cache.getString(key);
      if (raw === NullCacheSentinel) return null;
      if (raw !== null) return JSON.parse(raw) as T;
    } catch {
      // Fall through to database loader on Redis or JSON error.
    }
  }

  const loaded = (await loader()) ?? null;
  if (cache?.distributed) {
    try {
      if (loaded !== null) {
        await cache.set(key, loaded, PositiveCacheTtlMs);
      } else {
        await cache.setString(key, NullCacheSentinel, NegativeCacheTtlMs);
      }
    } catch {
      // Best-effort cache population.
    }
  }
  return loaded;
}

/**
 * Invalidates the cached role menu group lookup for a guild and group ID.
 */
export async function invalidateGroupCache(
  services: ModuleServices,
  guildId: string,
  groupId: string,
): Promise<void> {
  const cache = services.db.cache;
  if (!cache?.distributed) return;
  await cache.del(groupCacheKey(guildId, groupId)).catch(() => undefined);
}

export async function findGroup(
  services: ModuleServices,
  guildId: string,
  reference: string,
): Promise<GroupRecord | null> {
  return services.db.roleMenus.findGroup(guildId, reference);
}

/**
 * Finds a role menu group by ID, using the distributed cache when available.
 */
export async function findGroupById(
  services: ModuleServices,
  guildId: string,
  groupId: string,
): Promise<GroupRecord | null> {
  return cachedRecord(services, groupCacheKey(guildId, groupId), () =>
    services.db.roleMenus.findGroupById(guildId, groupId),
  );
}

export function rulesFor(
  group: MenuGroup,
  options: readonly MenuOption[],
): RoleMenuRules {
  return {
    mode: groupMode(group),
    requireOne: group.requireOne,
    autoToggle: group.autoToggle,
    maxSelections: group.maxSelections,
    optionRoleIds: options.map((option) => option.roleId),
  };
}

export function currentOptionRoleIds(
  member: GuildMember,
  options: readonly MenuOption[],
): string[] {
  return options
    .filter((option) => member.roles.cache.has(option.roleId))
    .map((option) => option.roleId);
}

export async function fetchMember(
  guild: Guild,
  userId: string,
): Promise<GuildMember | null> {
  return (
    guild.members.cache.get(userId) ??
    (await guild.members.fetch(userId).catch(() => null))
  );
}

function roleIssue(
  guild: Guild,
  me: GuildMember | null,
  role: Role,
): string | null {
  if (!me) return "I cannot inspect my server member.";
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return "I need the **Manage Roles** permission to update roles.";
  }
  if (role.id === guild.id)
    return "The @everyone role cannot be a menu option.";
  if (role.managed) {
    return "That role is managed by an integration and cannot be assigned.";
  }
  if (role.position >= me.roles.highest.position) {
    return "That role is above or equal to my highest role.";
  }
  return null;
}

function memberIssue(
  guild: Guild,
  me: GuildMember | null,
  member: GuildMember,
): string | null {
  if (member.id === guild.ownerId) {
    return "The server owner's roles cannot be managed by a bot.";
  }
  if (!me) return "I cannot inspect my server member.";
  if (member.roles.highest.position >= me.roles.highest.position) {
    return "That member's highest role is above or equal to mine.";
  }
  return null;
}

async function resolveRoles(
  guild: Guild,
  roleIds: readonly string[],
): Promise<Map<string, Role>> {
  const resolved = new Map<string, Role>();
  for (const roleId of roleIds) {
    const role =
      guild.roles.cache.get(roleId) ??
      (await guild.roles.fetch(roleId).catch(() => null));
    if (role) resolved.set(roleId, role);
  }
  return resolved;
}

async function recordTempRole(
  services: ModuleServices,
  group: MenuGroup,
  userId: string,
  roleId: string,
  optionId: string | null,
): Promise<void> {
  const duration = group.tempDurationSeconds;
  if (!duration || duration <= 0) {
    await services.db.roleMenus
      .deleteTempRole(group.guildId, userId, roleId)
      .catch(() => undefined);
    return;
  }
  const expiresAt = tempRoleExpiry(new Date(), duration);
  if (!expiresAt) return;
  await services.db.roleMenus
    .upsertTempRole(
      group.guildId,
      userId,
      roleId,
      expiresAt,
      group.id,
      optionId,
    )
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.(
        "role menu temp role record failed",
        { guildId: group.guildId, userId, roleId, error },
      );
    });
}

async function clearTempRole(
  services: ModuleServices,
  guildId: string,
  userId: string,
  roleId: string,
): Promise<void> {
  await services.db.roleMenus
    .deleteTempRole(guildId, userId, roleId)
    .catch(() => undefined);
}

interface PlanInput {
  readonly addRoleIds: readonly string[];
  readonly removeRoleIds: readonly string[];
  readonly selectedRoleIds: readonly string[];
  readonly refreshRoleIds: readonly string[];
}

function roleMentions(roleIds: readonly string[]): string {
  return roleIds.map((roleId) => `<@&${roleId}>`).join(", ");
}

async function applyPlan(
  services: ModuleServices,
  guild: Guild,
  member: GuildMember,
  group: MenuGroup,
  options: readonly MenuOption[],
  plan: PlanInput,
): Promise<ApplyResult> {
  const changed = plan.addRoleIds.length > 0 || plan.removeRoleIds.length > 0;
  const temporary = Boolean(
    group.tempDurationSeconds && group.tempDurationSeconds > 0,
  );

  const me = await botMember(guild);

  if (changed) {
    const memberProblem = memberIssue(guild, me, member);
    if (memberProblem) return { ok: false, message: memberProblem };
  }

  const roles = await resolveRoles(guild, [
    ...plan.addRoleIds,
    ...plan.removeRoleIds,
  ]);
  for (const roleId of [...plan.addRoleIds, ...plan.removeRoleIds]) {
    const role = roles.get(roleId);
    if (!role) {
      return {
        ok: false,
        message:
          "One of this menu's roles no longer exists. Ask staff to refresh the menu.",
      };
    }
    const issue = roleIssue(guild, me, role);
    if (issue) return { ok: false, message: issue };
  }

  const reason = `Role menu: ${group.name}`;
  let removed: readonly string[] = [];
  if (plan.removeRoleIds.length > 0) {
    try {
      await member.roles.remove([...plan.removeRoleIds], reason);
      removed = plan.removeRoleIds;
    } catch (error) {
      services.observability?.logger?.warn?.("role menu role removal failed", {
        guildId: guild.id,
        userId: member.id,
        groupId: group.id,
        roleIds: plan.removeRoleIds,
        error,
      });
      return {
        ok: false,
        message: `I could not remove ${roleMentions(plan.removeRoleIds)}. Check my **Manage Roles** permission and role position.`,
      };
    }
  }

  let added: readonly string[] = [];
  if (plan.addRoleIds.length > 0) {
    try {
      await member.roles.add([...plan.addRoleIds], reason);
      added = plan.addRoleIds;
    } catch (error) {
      services.observability?.logger?.warn?.("role menu role grant failed", {
        guildId: guild.id,
        userId: member.id,
        groupId: group.id,
        roleIds: plan.addRoleIds,
        error,
      });
      if (removed.length === 0) {
        return {
          ok: false,
          message: `I could not add ${roleMentions(plan.addRoleIds)}. Check my **Manage Roles** permission and role position.`,
        };
      }
      const restored = await member.roles
        .add([...removed], reason)
        .then(() => true)
        .catch((restoreError: unknown) => {
          services.observability?.logger?.warn?.(
            "role menu role restore failed",
            {
              guildId: guild.id,
              userId: member.id,
              groupId: group.id,
              roleIds: removed,
              error: restoreError,
            },
          );
          return false;
        });
      return {
        ok: false,
        message: restored
          ? `I could not add ${roleMentions(plan.addRoleIds)}, so your previous roles were restored. Check my **Manage Roles** permission and role position.`
          : `I could not add ${roleMentions(plan.addRoleIds)} or restore ${roleMentions(removed)}. Ask staff to fix your roles.`,
      };
    }
  }

  const optionByRoleId = new Map(
    options.map((option) => [option.roleId, option.id]),
  );
  for (const roleId of removed) {
    await clearTempRole(services, group.guildId, member.id, roleId);
  }
  for (const roleId of added) {
    await recordTempRole(
      services,
      group,
      member.id,
      roleId,
      optionByRoleId.get(roleId) ?? null,
    );
  }

  const refreshed: string[] = [];
  if (temporary) {
    for (const roleId of plan.refreshRoleIds) {
      if (!plan.selectedRoleIds.includes(roleId)) continue;
      if (added.includes(roleId)) continue;
      await recordTempRole(
        services,
        group,
        member.id,
        roleId,
        optionByRoleId.get(roleId) ?? null,
      );
      refreshed.push(roleId);
    }
  }

  return {
    ok: true,
    addedRoleIds: added,
    removedRoleIds: removed,
    refreshedRoleIds: refreshed,
    changed: added.length > 0 || removed.length > 0,
    temporary,
  };
}

export async function applyRoleSelection(
  services: ModuleServices,
  guild: Guild,
  member: GuildMember,
  group: MenuGroup,
  options: readonly MenuOption[],
  requestedRoleIds: readonly string[],
  selectionMode: SelectionMode,
): Promise<ApplyResult> {
  const locked = await withTryKeyLock(
    services,
    roleMenuLockKey(group.guildId, member.id, group.id),
    RoleSelectionLockTtlMs,
    async (): Promise<ApplyResult> => {
      const current = currentOptionRoleIds(member, options);
      const request = {
        rules: rulesFor(group, options),
        currentRoleIds: current,
        requestedRoleIds,
      };
      const plan =
        selectionMode === "replace" ? planReplace(request) : planSelection(request);
      if (!plan.ok) return { ok: false, message: plan.message };

      const currentSet = new Set(current);
      const refreshRoleIds = group.tempDurationSeconds
        ? requestedRoleIds.filter((roleId) => currentSet.has(roleId))
        : [];

      return applyPlan(services, guild, member, group, options, {
        addRoleIds: plan.addRoleIds,
        removeRoleIds: plan.removeRoleIds,
        selectedRoleIds: plan.selectedRoleIds,
        refreshRoleIds,
      });
    },
  );
  if (locked.acquired) return locked.result;
  return {
    ok: false,
    message: "Another role change is already in progress. Try again in a moment.",
  };
}
