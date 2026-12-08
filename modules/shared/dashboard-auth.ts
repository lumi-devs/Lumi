import type { ModuleServices } from "@lumi/module-kit";
import { hasAdminAccess, isBotOwner, roleIdsFrom } from "@lumi/permits";
import type { Guild, GuildMember } from "discord.js";

const SnowflakePattern = /^\d{16,22}$/;

export interface DashboardActor {
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly userId: string;
  readonly privileged: boolean;
}

export type DashboardActorResult =
  | { readonly ok: true; readonly actor: DashboardActor }
  | { readonly ok: false; readonly status: number; readonly error: string };

export function isSnowflakeId(value: unknown): value is string {
  return typeof value === "string" && SnowflakePattern.test(value);
}

/**
 * Authorizes a dashboard-initiated mutation for a guild. The internal RPC
 * bearer only proves the caller is the dashboard; the human actor must still
 * hold Manage Server or an admin permit in that guild.
 */
export async function authorizeDashboardActor(
  services: ModuleServices,
  guildId: string,
  userId: unknown,
): Promise<DashboardActorResult> {
  if (!isSnowflakeId(userId)) {
    return { ok: false, status: 400, error: "invalid_actor" };
  }
  const guild =
    services.client.guilds.cache.get(guildId) ??
    (await services.client.guilds.fetch(guildId).catch(() => null));
  if (!guild) {
    return { ok: false, status: 404, error: "guild_not_found" };
  }
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) {
    return { ok: false, status: 403, error: "not_a_member" };
  }
  if (isBotOwner(member.id)) {
    return {
      ok: true,
      actor: { guild, member, userId: member.id, privileged: true },
    };
  }
  const allowed = await hasAdminAccess(
    { permits: services.permits, config: services.config },
    {
      guildId: guild.id,
      userId: member.id,
      roleIds: roleIdsFrom(member, guild.id),
      guildOwnerId: guild.ownerId,
    },
    { memberPermissions: member.permissions },
  );
  if (!allowed) {
    return { ok: false, status: 403, error: "forbidden" };
  }
  return {
    ok: true,
    actor: { guild, member, userId: member.id, privileged: false },
  };
}
