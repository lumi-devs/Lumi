import type { ModuleServices } from "@lumi/module-kit";
import { hasPermitAccess, roleIdsFrom } from "@lumi/permits";
import type { Guild, GuildMember } from "discord.js";
import { isTrusted, securityKey } from "../../shared/security.js";
import type { SecurityConfig } from "../../shared/security-config.js";
import type { AutomodConfig } from "./config.js";
import { isShopExempt } from "./shopPerks.js";

export interface ExemptionSubject {
  readonly userId: string;
  readonly roleIds: readonly string[];
  readonly channelId: string;
}

/** Checks the guild-configured role, channel, and member exemptions. */
export function configExempts(
  config: AutomodConfig,
  subject: ExemptionSubject,
): boolean {
  if (config.exemptUserIds.includes(subject.userId)) return true;
  if (config.exemptChannelIds.includes(subject.channelId)) return true;
  return subject.roleIds.some((roleId) =>
    config.exemptRoleIds.includes(roleId),
  );
}

export interface ExemptionCheck {
  readonly services: ModuleServices;
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly security: SecurityConfig;
  readonly config: AutomodConfig;
  readonly channelId: string;
}

/**
 * Trusted roles, configured exemptions, shop exemptions, and the
 * `automod.bypass` permit all skip automod for a member.
 */
export async function isAutomodExempt(check: ExemptionCheck): Promise<boolean> {
  const { services, guild, member, security, config, channelId } = check;

  if (isTrusted(member, guild, security)) return true;
  if (
    configExempts(config, {
      userId: member.id,
      roleIds: roleIdsFrom(member, guild.id),
      channelId,
    })
  ) {
    return true;
  }
  if (await isShopExempt(services, guild.id, member.id)) return true;

  const cache = services.db.cache;
  const load = () =>
    hasPermitAccess(
      services,
      {
        guildId: guild.id,
        userId: member.id,
        roleIds: roleIdsFrom(member, guild.id),
        channelId,
        guildOwnerId: guild.ownerId,
      },
      "automod.bypass",
      { memberPermissions: member.permissions },
    );
  if (!cache.distributed) return load();
  const key = securityKey("automod", "bypass", guild.id, member.id);
  const cached = await cache
    .getOrLoad<boolean>(key, 60_000, load)
    .catch(() => null);
  return cached === true;
}
