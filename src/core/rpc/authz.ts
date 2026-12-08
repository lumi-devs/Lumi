import type { PermitRepository } from "@lumi/permits";
import { hasAdminAccess, isBotOwner, roleIdsFrom } from "@lumi/permits";
import type { Client, Guild, GuildMember } from "discord.js";

const SnowflakePattern = /^\d{16,22}$/;

export interface GuildActor {
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly userId: string;
  readonly privileged: boolean;
}

export type GuildActorResult =
  | { readonly ok: true; readonly actor: GuildActor }
  | { readonly ok: false; readonly status: number; readonly error: string };

export interface GuildActorOptions {
  readonly client: Client;
  readonly permits: PermitRepository;
  readonly config: { get(guildId: string, key: string): Promise<unknown> };
  readonly guildId: string;
  readonly userId: unknown;
}

export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && SnowflakePattern.test(value);
}

export async function authorizeGuildActor(
  options: GuildActorOptions,
): Promise<GuildActorResult> {
  if (!isSnowflake(options.userId)) {
    return { ok: false, status: 400, error: "invalid_actor" };
  }
  if (!isSnowflake(options.guildId)) {
    return { ok: false, status: 400, error: "invalid_guild" };
  }

  const guild =
    options.client.guilds.cache.get(options.guildId) ??
    (await options.client.guilds.fetch(options.guildId).catch(() => null));
  if (!guild) {
    return { ok: false, status: 404, error: "guild_not_found" };
  }

  const member = await guild.members
    .fetch(options.userId)
    .catch(() => null);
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
    {
      permits: options.permits,
      config: options.config,
    },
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
