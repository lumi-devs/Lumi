import type { ModuleServices } from "@lumi/module-kit";
import {
  hasPermitAccess,
  type PermitPermissionSet,
  roleIdsFrom,
} from "@lumi/permits";
import type {
  APIInteractionGuildMember,
  Guild,
  GuildMember,
} from "discord.js";
import type { TicketsConfig } from "./config.js";

type AnyMember = GuildMember | APIInteractionGuildMember | null | undefined;

export interface AccessContext {
  guildId: string;
  guildOwnerId?: string | null;
  userId: string;
  roleIds: string[];
  channelId?: string | null;
  memberPermissions?: PermitPermissionSet | null;
}

export interface TicketAccess {
  isStaff: boolean;
  isAdmin: boolean;
}

/** Upper bound on staff users added as members of one ticket thread. */
export const MaxThreadStaffMembers = 25;

const MemberScanPageSize = 100;
const MemberScanPages = 3;

/**
 * Resolves the members of the configured staff roles so they can be added to a
 * private ticket thread. Bounded to `limit` users: the role cache is consulted
 * first, then a capped guild member scan for cold caches.
 */
export async function resolveStaffThreadMemberIds(
  guild: Guild,
  roleIds: readonly string[],
  limit = MaxThreadStaffMembers,
): Promise<string[]> {
  const wanted = new Set(roleIds);
  if (wanted.size === 0 || limit <= 0) return [];

  const ids = new Set<string>();
  const addMembers = (members: Iterable<GuildMember>) => {
    for (const member of members) {
      if (ids.size >= limit) return;
      if (member.user.bot) continue;
      if (!member.roles.cache.some((role) => wanted.has(role.id))) continue;
      ids.add(member.id);
    }
  };

  for (const roleId of wanted) {
    if (ids.size >= limit) break;
    const role =
      guild.roles.cache.get(roleId) ??
      (await guild.roles.fetch(roleId).catch(() => null));
    if (!role) continue;
    addMembers(role.members.values());
  }
  if (ids.size > 0) return [...ids].slice(0, limit);

  // Cold member cache: scan a bounded number of guild member pages instead of
  // fetching the whole roster.
  let after: string | undefined;
  for (let page = 0; page < MemberScanPages && ids.size < limit; page += 1) {
    const batch = await guild.members
      .fetch({
        limit: MemberScanPageSize,
        ...(after ? { after } : {}),
      })
      .catch(() => null);
    if (!batch || batch.size === 0) break;
    const members = [...batch.values()];
    addMembers(members);
    after = members[members.length - 1]?.id;
    if (!after || members.length < MemberScanPageSize) break;
  }
  return [...ids].slice(0, limit);
}

export function roleIdsOf(member: AnyMember): string[] {
  return roleIdsFrom(member as GuildMember | null | undefined, "");
}

function permissionSet(value: unknown): PermitPermissionSet | null {
  return value && typeof value === "object" && "has" in value
    ? (value as PermitPermissionSet)
    : null;
}


export function accessContextFromInteraction(interaction: {
  guildId?: string | null;
  guild?: Guild | null;
  user: { id: string };
  member?: AnyMember;
  channelId?: string | null;
  memberPermissions?: PermitPermissionSet | null;
}): AccessContext | null {
  if (!interaction.guildId) return null;
  const member = interaction.member as AnyMember;
  return {
    guildId: interaction.guildId,
    guildOwnerId: interaction.guild?.ownerId ?? null,
    userId: interaction.user.id,
    roleIds: roleIdsOf(member),
    channelId: interaction.channelId ?? null,
    memberPermissions: permissionSet(
      interaction.memberPermissions ?? member?.permissions,
    ),
  };
}

export async function isTicketAdmin(
  services: ModuleServices,
  context: AccessContext,
): Promise<boolean> {
  return hasPermitAccess(
    services,
    {
      guildId: context.guildId,
      userId: context.userId,
      roleIds: context.roleIds,
      channelId: context.channelId ?? null,
      guildOwnerId: context.guildOwnerId ?? null,
    },
    "tickets.admin",
    { memberPermissions: context.memberPermissions ?? null },
  );
}

export async function isTicketStaff(
  services: ModuleServices,
  context: AccessContext,
  config: TicketsConfig,
  categoryStaffRoleIds: readonly string[] = [],
): Promise<boolean> {
  if (await isTicketAdmin(services, context)) return true;
  const roleSet = new Set(context.roleIds);
  if (config.staffRoleIds.some((roleId) => roleSet.has(roleId))) return true;
  if (categoryStaffRoleIds.some((roleId) => roleSet.has(roleId))) return true;
  return hasPermitAccess(
    services,
    {
      guildId: context.guildId,
      userId: context.userId,
      roleIds: context.roleIds,
      channelId: context.channelId ?? null,
      guildOwnerId: context.guildOwnerId ?? null,
    },
    "tickets.manage",
    { memberPermissions: context.memberPermissions ?? null },
  );
}

export async function ticketAccess(
  services: ModuleServices,
  context: AccessContext,
  config: TicketsConfig,
  categoryStaffRoleIds: readonly string[] = [],
): Promise<TicketAccess> {
  const isAdmin = await isTicketAdmin(services, context);
  if (isAdmin) return { isStaff: true, isAdmin: true };
  return {
    isStaff: await isTicketStaff(
      services,
      context,
      config,
      categoryStaffRoleIds,
    ),
    isAdmin: false,
  };
}
