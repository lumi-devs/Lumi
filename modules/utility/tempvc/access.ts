import type { ModuleServices } from "@lumi/module-kit";
import type { ChatInputCommandInteraction } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import { roleIdsOf } from "../../shared/roles.js";
import type { TempVcInteraction } from "./types.js";

export async function canUseTempVcAdmin(
  interaction: ChatInputCommandInteraction | TempVcInteraction,
  services: ModuleServices,
): Promise<boolean> {
  if (!interaction.guildId) return false;
  if (interaction.guild?.ownerId === interaction.user.id) return true;

  const enforcePermits =
    (await services.config?.get?.(interaction.guildId, "enforcePermits")) ===
    true;
  const member = interaction.member;
  const permissions = interaction.memberPermissions ?? member?.permissions;
  if (
    !enforcePermits &&
    permissions &&
    typeof permissions !== "string" &&
    (permissions.has(PermissionFlagsBits.ManageGuild) ||
      permissions.has(PermissionFlagsBits.Administrator))
  ) {
    return true;
  }

  if (
    !services.permits ||
    typeof services.permits.explainPermit !== "function"
  ) {
    return false;
  }

  try {
    const result = await services.permits.explainPermit(
      {
        guildId: interaction.guildId,
        userId: interaction.user.id,
        roleIds: roleIdsOf(member),
        ...(interaction.channelId ? { channelId: interaction.channelId } : {}),
        guildOwnerId: interaction.guild?.ownerId,
        permitNode: "tempvc.admin",
        managerBypass: !enforcePermits,
      },
      services.client,
    );
    return result?.allowed === true;
  } catch (error) {
    services.observability?.logger?.warn?.("tempvc permit lookup failed", {
      guildId: interaction.guildId,
      userId: interaction.user.id,
      error,
    });
    return false;
  }
}
