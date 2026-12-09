import type { ModuleServices } from "@lumi/module-kit";
import {
  hasPermitAccess,
  type PermitPermissionSet,
  permitActorFromInteraction,
} from "@lumi/permits";
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
} from "discord.js";
import type { SnipeConfig } from "./config.js";

export const SnipePermitNode = "utility.snipe";

export function hasManageMessages(
  permissions: PermitPermissionSet | null | undefined,
): boolean {
  return permissions?.has(PermissionFlagsBits.ManageMessages) ?? false;
}

export interface SnipeAccessInput {
  readonly interaction: ChatInputCommandInteraction;
  readonly services: ModuleServices;
  readonly config: SnipeConfig;
  readonly permissions: PermitPermissionSet | null;
}

/**
 * Manage Messages in the target channel is always sufficient. When
 * `allowModeratorsOnly` is false, the `utility.snipe` permit may grant access
 * instead for staff roles that should not receive Manage Messages.
 */
export async function canUseSnipe(input: SnipeAccessInput): Promise<boolean> {
  if (hasManageMessages(input.permissions)) return true;
  if (input.config.allowModeratorsOnly) return false;

  return hasPermitAccess(
    input.services,
    permitActorFromInteraction(input.interaction),
    SnipePermitNode,
    { memberPermissions: input.permissions },
  );
}
