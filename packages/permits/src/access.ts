import { whitelistScopeForNode } from "./constants.js";
import { isBotOwner } from "./evaluator.js";
import type { PermitRepository } from "./repository.js";
import type { PermitPermissionSet } from "./types.js";

export interface PermitAccessConfig {
  get(guildId: string, key: string): Promise<unknown>;
}

export interface PermitAccessLogger {
  warn?(message: string, meta?: unknown): void;
}

export interface PermitAccessDeps {
  readonly permits: PermitRepository;
  readonly config: PermitAccessConfig;
  readonly observability?: { readonly logger?: PermitAccessLogger };
}

export interface PermitActor {
  readonly guildId: string | null | undefined;
  readonly userId: string;
  readonly roleIds?: readonly string[];
  readonly channelId?: string | null;
  readonly guildOwnerId?: string | null;
}

export interface PermitAccessOptions {
  readonly memberPermissions: PermitPermissionSet | null | undefined;
}

export interface MemberRoles {
  roles?: string[] | { cache?: { values(): IterableIterator<{ id: string }> } };
}

export async function permitEnforcementEnabled(
  config: PermitAccessConfig,
  guildId: string,
): Promise<boolean> {
  return (await config.get(guildId, "enforcePermits")) === true;
}

export function roleIdsFrom(
  member: MemberRoles | null | undefined,
  guildId: string,
): string[] {
  const roles = member?.roles;
  if (!roles) return [];
  const ids = Array.isArray(roles)
    ? roles
    : Array.from(roles.cache?.values() ?? [], (role) => role.id);
  return Array.from(new Set(ids)).filter((roleId) => roleId !== guildId);
}

export interface PermitInteractionLike {
  readonly guildId?: string | null;
  readonly guild?: { readonly ownerId?: string | null } | null;
  readonly channelId?: string | null;
  readonly user: { readonly id: string };
  readonly member?: MemberRoles | null;
}

export function permitActorFromInteraction(
  interaction: PermitInteractionLike,
): PermitActor {
  const guildId = interaction.guildId ?? null;
  return {
    guildId,
    userId: interaction.user.id,
    roleIds: roleIdsFrom(interaction.member, guildId ?? ""),
    channelId: interaction.channelId ?? null,
    guildOwnerId: interaction.guild?.ownerId ?? null,
  };
}

function normalizeRoleIds(
  roleIds: readonly string[] | undefined,
  guildId: string,
): string[] {
  return Array.from(new Set(roleIds ?? [])).filter(
    (roleId) => roleId !== guildId,
  );
}

export async function hasPermitAccess(
  services: PermitAccessDeps,
  actor: PermitActor,
  node: string,
  options: PermitAccessOptions,
): Promise<boolean> {
  const guildId = actor.guildId;
  if (!guildId) return false;
  if (isBotOwner(actor.userId)) return true;
  if (actor.guildOwnerId && actor.guildOwnerId === actor.userId) return true;

  const roleIds = normalizeRoleIds(actor.roleIds, guildId);
  const memberPermissions = options.memberPermissions ?? null;

  try {
    const managerBypass = !(await permitEnforcementEnabled(
      services.config,
      guildId,
    ));
    const result = await services.permits.explainPermit({
      guildId,
      userId: actor.userId,
      roleIds,
      ...(actor.channelId ? { channelId: actor.channelId } : {}),
      guildOwnerId: actor.guildOwnerId ?? null,
      permitNode: node,
      managerBypass,
      memberPermissions,
    });
    if (result.allowed) return true;

    const scope = whitelistScopeForNode(node);
    if (scope === null) return false;
    return services.permits.hasWhitelistScope(
      {
        guildId,
        userId: actor.userId,
        roleIds,
        ...(actor.channelId ? { channelId: actor.channelId } : {}),
        guildOwnerId: actor.guildOwnerId ?? null,
        memberPermissions,
      },
      scope,
    );
  } catch (error) {
    services.observability?.logger?.warn?.("permit access check failed", {
      guildId,
      userId: actor.userId,
      node,
      error,
    });
    return false;
  }
}

export function hasAdminAccess(
  services: PermitAccessDeps,
  actor: PermitActor,
  options: PermitAccessOptions,
): Promise<boolean> {
  return hasPermitAccess(services, actor, "admin.*", options);
}
