import { errorMessage, type ModuleServices } from "@lumi/module-kit";
import type { GuildMember } from "discord.js";
import { deleteStored, securityKey } from "../../shared/security.js";
import type { VerificationConfig } from "./config.js";

const Module = "verification";

export function pendingKey(guildId: string, userId: string): string {
  return securityKey(Module, "pending", guildId, userId);
}

export function pendingSetKey(guildId: string): string {
  return securityKey(Module, "pending-set", guildId);
}

export async function clearPending(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<void> {
  await Promise.all([
    deleteStored(services, pendingKey(guildId, userId)),
    services.db.cache.sRem(pendingSetKey(guildId), userId),
  ]);
}

export async function grantVerified(
  services: ModuleServices,
  member: GuildMember,
  config: VerificationConfig,
): Promise<boolean> {
  if (!config.verifiedRoleId) return false;
  return member.roles
    .add(config.verifiedRoleId, "Verification complete")
    .then(async () => {
      if (config.pendingRoleId) {
        await member.roles
          .remove(config.pendingRoleId, "Verification complete")
          .catch(() => undefined);
      }
      return true;
    })
    .catch((error: unknown) => {
      services.observability?.logger?.warn?.("verification role grant failed", {
        guildId: member.guild.id,
        userId: member.id,
        error: errorMessage(error),
      });
      return false;
    });
}
