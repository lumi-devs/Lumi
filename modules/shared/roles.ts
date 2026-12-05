import { isSnowflake } from "@lumi/foundation";
import type { ModuleServices } from "@lumi/module-kit";
import type {
  APIInteractionGuildMember,
  ChatInputCommandInteraction,
  Guild,
  GuildMember,
  Role,
} from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import type { z } from "zod";

export function roleIdsOf(
  member: GuildMember | APIInteractionGuildMember | null | undefined,
): string[] {
  if (!member) return [];
  const roles: unknown = member.roles;
  if (Array.isArray(roles)) {
    return roles.filter(
      (roleId): roleId is string => typeof roleId === "string",
    );
  }
  const cache = (roles as { cache?: Map<string, unknown> } | undefined)?.cache;
  return cache ? [...cache.keys()] : [];
}

export function parseRoleIds(input: string | null | undefined): string[] {
  if (!input) return [];
  const ids = input.match(/\d{17,20}/g) ?? [];
  return [...new Set(ids.filter(isSnowflake))];
}

export function roleMentions(roleIds: readonly string[]): string {
  if (roleIds.length === 0) return "None";
  return roleIds.map((roleId) => `<@&${roleId}>`).join(", ");
}

export async function readConfig<T>(
  services: ModuleServices,
  guildId: string,
  key: string,
  schema: z.ZodType<T>,
  label: string,
): Promise<T> {
  let stored: unknown = null;
  try {
    stored = await services.moduleConfig.read(
      guildId,
      services.moduleName ?? key,
      key,
    );
  } catch (error) {
    services.observability?.logger?.warn?.(`[${label}] config read failed`, {
      guildId,
      error,
    });
  }
  const parsed = schema.safeParse(stored ?? {});
  if (parsed.success) return parsed.data;

  services.observability?.logger?.warn?.(
    `[${label}] invalid configuration, using defaults`,
    { guildId, issues: parsed.error.issues },
  );
  return schema.parse({});
}

export async function saveConfig<T>(
  services: ModuleServices,
  guildId: string,
  key: string,
  value: T,
): Promise<boolean> {
  if (typeof services.config.set !== "function") return false;
  try {
    await services.config.set(guildId, key, value);
    return true;
  } catch (error) {
    services.observability?.logger?.warn?.("[roles] config save failed", {
      guildId,
      key,
      error,
    });
    return false;
  }
}

function hasGuildPermission(
  interaction: ChatInputCommandInteraction,
  permission: bigint,
): boolean {
  if (!interaction.guildId) return false;
  if (interaction.guild?.ownerId === interaction.user.id) return true;
  const permissions =
    interaction.memberPermissions ?? interaction.member?.permissions;
  if (!permissions || typeof permissions === "string") return false;
  return (
    permissions.has(permission) ||
    permissions.has(PermissionFlagsBits.Administrator)
  );
}

export function hasManageServer(
  interaction: ChatInputCommandInteraction,
): boolean {
  return hasGuildPermission(interaction, PermissionFlagsBits.ManageGuild);
}

export function hasManageRoles(
  interaction: ChatInputCommandInteraction,
): boolean {
  return hasGuildPermission(interaction, PermissionFlagsBits.ManageRoles);
}

export async function hasRolePermit(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  node: string,
  enforcePermits = false,
): Promise<boolean> {
  if (!interaction.guildId) return false;
  try {
    const result = await services.permits.explainPermit(
      {
        guildId: interaction.guildId,
        userId: interaction.user.id,
        roleIds: roleIdsOf(interaction.member),
        channelId: interaction.channelId,
        guildOwnerId: interaction.guild?.ownerId,
        permitNode: node,
        managerBypass: !enforcePermits,
      },
      services.client,
    );
    return result?.allowed === true;
  } catch (error) {
    services.observability?.logger?.warn?.("[roles] permit check failed", {
      guildId: interaction.guildId,
      userId: interaction.user.id,
      node,
      error,
    });
    return false;
  }
}

export async function canManageRolesCommand(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  node: string,
): Promise<boolean> {
  const enforcePermits =
    (await services.config.get(interaction.guildId ?? "", "enforcePermits")) ===
    true;
  if (!enforcePermits && hasManageRoles(interaction)) return true;
  return hasRolePermit(interaction, services, node, enforcePermits);
}

export interface RoleHierarchyInput {
  botIsOwner: boolean;
  botTopPosition: number;
  rolePosition: number;
  roleManaged?: boolean;
}

export type RoleHierarchyDecision =
  { allowed: true } | { allowed: false; reason: string };

export function canManageRole(
  input: RoleHierarchyInput,
): RoleHierarchyDecision {
  if (input.rolePosition <= 0) {
    return { allowed: false, reason: "The @everyone role cannot be managed." };
  }
  if (input.roleManaged) {
    return {
      allowed: false,
      reason: "That role is managed by an integration.",
    };
  }
  if (input.botIsOwner) return { allowed: true };
  if (input.botTopPosition > input.rolePosition) return { allowed: true };
  return {
    allowed: false,
    reason: "The bot needs a role higher than the target role.",
  };
}

export function roleFromGuild(guild: Guild, roleId: string): Role | null {
  return guild.roles.cache.get(roleId) ?? null;
}

export function canBotManageGuildRole(
  guild: Guild,
  bot: GuildMember | null,
  role: Pick<Role, "position" | "managed">,
): RoleHierarchyDecision {
  return canManageRole({
    botIsOwner: bot?.id === guild.ownerId,
    botTopPosition: bot?.roles.highest.position ?? 0,
    rolePosition: role.position,
    roleManaged: role.managed,
  });
}

export async function resolveActorMember(
  guild: Guild,
  userId: string,
  member?: GuildMember | APIInteractionGuildMember | null,
): Promise<GuildMember | null> {
  if (member && "roles" in member && "highest" in member.roles) {
    return member as GuildMember;
  }
  return guild.members.cache.get(userId) ?? (await fetchMember(guild, userId));
}

export function canActorManageGuildRole(
  guild: Guild,
  actor: GuildMember | null,
  role: Pick<Role, "position">,
): RoleHierarchyDecision {
  if (!actor) {
    return {
      allowed: false,
      reason: "I could not verify your server roles. Try again.",
    };
  }
  if (
    actor.id === guild.ownerId ||
    actor.roles.highest.position > role.position
  ) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason:
      "You cannot manage a role equal to or higher than your highest role.",
  };
}

export function canManageGuildRole(
  guild: Guild,
  bot: GuildMember | null,
  actor: GuildMember | null,
  role: Pick<Role, "position" | "managed">,
): RoleHierarchyDecision {
  const botDecision = canBotManageGuildRole(guild, bot, role);
  if (!botDecision.allowed) return botDecision;
  return canActorManageGuildRole(guild, actor, role);
}

export async function botMember(guild: Guild): Promise<GuildMember | null> {
  if (guild.members.me) return guild.members.me;
  if (typeof guild.members.fetchMe !== "function") return null;
  return guild.members.fetchMe().catch(() => null);
}

export async function fetchMember(
  guild: Guild,
  userId: string,
): Promise<GuildMember | null> {
  return guild.members.fetch(userId).catch(() => null);
}

export interface RoleChangeResult {
  changed: string[];
  failed: string[];
}

async function changeMemberRoles(
  services: ModuleServices,
  guild: Guild,
  member: GuildMember,
  roleIds: readonly string[],
  reason: string,
  mode: "add" | "remove",
): Promise<RoleChangeResult> {
  const bot = await botMember(guild);
  const changed: string[] = [];
  const failed: string[] = [];
  for (const roleId of roleIds) {
    const hasRole = member.roles.cache.has(roleId);
    if (mode === "add" ? hasRole : !hasRole) continue;
    const role = roleFromGuild(guild, roleId);
    if (!role) {
      failed.push(roleId);
      continue;
    }
    const decision = canBotManageGuildRole(guild, bot, role);
    if (!decision.allowed) {
      failed.push(roleId);
      continue;
    }
    const ok = await member.roles[mode](role, reason)
      .then(() => true)
      .catch((error: unknown) => {
        services.observability?.logger?.warn?.(
          `[roles] failed to ${mode} role`,
          { guildId: guild.id, userId: member.id, roleId, error },
        );
        return false;
      });
    if (ok) changed.push(roleId);
    else failed.push(roleId);
  }
  return { changed, failed };
}

export function addMemberRoles(
  services: ModuleServices,
  guild: Guild,
  member: GuildMember,
  roleIds: readonly string[],
  reason: string,
): Promise<RoleChangeResult> {
  return changeMemberRoles(services, guild, member, roleIds, reason, "add");
}

export function removeMemberRoles(
  services: ModuleServices,
  guild: Guild,
  member: GuildMember,
  roleIds: readonly string[],
  reason: string,
): Promise<RoleChangeResult> {
  return changeMemberRoles(services, guild, member, roleIds, reason, "remove");
}
