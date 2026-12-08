import {
  canManageMember,
  type ModuleServices,
  type ShopPerkPurchase,
} from "@lumi/module-kit";
import { type GuildMember, PermissionFlagsBits } from "discord.js";

const MaxTimeoutMs = 28 * 24 * 60 * 60 * 1000;

async function quietTarget(
  purchase: ShopPerkPurchase,
  services: ModuleServices,
): Promise<
  { ok: true; member: GuildMember } | { ok: false; detail: string }
> {
  const guild = services.client.guilds.cache.get(purchase.guildId);
  if (!guild) return { ok: false, detail: "The server is not available." };
  const member = await guild.members
    .fetch(purchase.userId)
    .catch(() => null);
  if (!member) return { ok: false, detail: "Your member record is missing." };
  if (member.id === guild.ownerId) {
    return { ok: false, detail: "The server owner cannot be muted." };
  }
  if (
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ModerateMembers)
  ) {
    return {
      ok: false,
      detail: "Staff members cannot be muted by the shop.",
    };
  }
  const manage = canManageMember(guild, member);
  if (!manage.ok) {
    return {
      ok: false,
      detail: manage.reason ?? "I cannot manage that member.",
    };
  }
  return { ok: true, member };
}

export function registerQuietMode(services: ModuleServices): (() => void)[] {
  if (!services.shop) return [];
  return [
    services.shop.register({
      key: "moderation.quiet_mode",
      name: "Quiet Mode",
      description:
        "Timeout yourself for a set time. Works on normal members only, never staff.",
      defaultPrice: 250,
      defaultDurationDays: 1,
      async grant(purchase) {
        if (purchase.expiresAt === null) {
          return {
            ok: false as const,
            detail: "Quiet mode needs a duration of at least one day.",
          };
        }
        const target = await quietTarget(purchase, services);
        if (!target.ok) return { ok: false as const, detail: target.detail };
        const remaining = Math.min(
          Math.max(purchase.expiresAt - Date.now(), 60_000),
          MaxTimeoutMs,
        );
        await target.member.timeout(remaining, "Quiet mode (shop purchase)");
        return {
          ok: true as const,
          detail: `You are muted for ${Math.ceil(remaining / 60_000)} minutes.`,
        };
      },
      async revoke(purchase) {
        const target = await quietTarget(purchase, services);
        if (!target.ok) return;
        const until = target.member.communicationDisabledUntilTimestamp;
        if (until === null) return;
        if (
          purchase.expiresAt !== null &&
          until > purchase.expiresAt + 60_000
        ) {
          return;
        }
        await target.member
          .timeout(null, "Quiet mode ended")
          .catch(() => undefined);
      },
    }),
  ];
}
