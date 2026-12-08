import { errorMessage } from "@lumi/module-kit";
import { isBotOwner, type Permit, type PermitTargetType } from "@lumi/permits";
import { ephemeralCard, makeSuccessCard } from "@lumi/ui";
import {
  expiryFromValue,
  targetMention,
  targetTypeLabel,
} from "../../permits/format.js";
import { parsePermitId, replyEphemeralError } from "../common.js";
import type { PermitHost } from "./host.js";
import { missingPermitCard } from "./listViews.js";

const TargetTypes: readonly PermitTargetType[] = ["USER", "ROLE", "CHANNEL"];

function targetTypeFrom(raw: string | undefined): PermitTargetType | null {
  return TargetTypes.find((targetType) => targetType === raw) ?? null;
}

async function loadManageablePermit(
  host: PermitHost,
  permitId: number,
): Promise<Permit | null> {
  const permit = await host.permitRepo.getPermit(host.guildId, permitId);
  if (!permit) {
    await host.interaction.update(missingPermitCard());
    return null;
  }
  if (!host.canManagePrivilegedPermit(permit)) {
    await host.interaction.update(host.privilegedPermitError());
    return null;
  }
  return permit;
}

export async function handleAssignAction(
  host: PermitHost,
  customId: string,
): Promise<boolean> {
  const interaction = host.interaction;

  if (customId.startsWith("permit_assign:")) {
    const permitId = parsePermitId(customId.split(":")[1]);
    if (permitId === null) return true;
    const permit = await loadManageablePermit(host, permitId);
    if (!permit) return true;
    await interaction.update(
      await host.assignCard({
        kind: "assign",
        permitId,
        targetType: "USER",
        targetId: undefined,
      }),
    );
    return true;
  }

  if (customId.startsWith("permit_unassign:")) {
    const permitId = parsePermitId(customId.split(":")[1]);
    if (permitId === null) return true;
    const permit = await loadManageablePermit(host, permitId);
    if (!permit) return true;
    await interaction.update(await host.unassignCard(permitId));
    return true;
  }

  return false;
}

export async function handleAssignSelect(
  host: PermitHost,
  customId: string,
): Promise<boolean> {
  const interaction = host.interaction;
  if (!interaction.isAnySelectMenu()) return false;

  if (customId.startsWith("permit_unassign_select:")) {
    const permitId = parsePermitId(customId.split(":")[1]);
    if (permitId === null) return true;
    const permit = await loadManageablePermit(host, permitId);
    if (!permit) return true;
    const value = interaction.values[0];
    if (value === undefined) return true;
    const separator = value.indexOf(":");
    if (separator === -1) return true;

    const targetType = value.slice(0, separator) as PermitTargetType;
    const targetId = value.slice(separator + 1);

    try {
      await host.permitRepo.unassignPermit(
        host.guildId,
        permitId,
        targetType,
        targetId,
      );
      await interaction.update(await host.detailCard(permitId));
      await interaction.followUp(
        ephemeralCard(
          makeSuccessCard(
            "Assignment removed",
            `Removed ${targetTypeLabel(targetType)} ${targetMention(targetType, targetId)}.`,
          ),
        ),
      );
    } catch (error: unknown) {
      await replyEphemeralError(
        interaction,
        "Unassign Failed",
        `Could not remove the assignment: ${errorMessage(error)}`,
      );
    }
    return true;
  }

  const [action, rawPermitId, rawTargetType, rawTargetId] =
    customId.split(":");
  if (action !== "permit_assign_type" && action !== "permit_assign_target" && action !== "permit_assign_expiry") {
    return false;
  }

  const permitId = parsePermitId(rawPermitId);
  if (permitId === null) return true;
  const permit = await loadManageablePermit(host, permitId);
  if (!permit) return true;

  if (action === "permit_assign_type") {
    const requested = targetTypeFrom(interaction.values[0]);
    const targetType = permit.builtin ? "USER" : requested;
    if (targetType === null) return true;
    await interaction.update(
      await host.assignCard({
        kind: "assign",
        permitId,
        targetType,
        targetId: undefined,
      }),
    );
    return true;
  }

  const targetType = permit.builtin ? "USER" : targetTypeFrom(rawTargetType);
  if (targetType === null) return true;

  if (action === "permit_assign_target") {
    const targetId = interaction.values[0];
    if (targetId === undefined) return true;
    await interaction.update(
      await host.assignExpiryCard({
        kind: "assign",
        permitId,
        targetType,
        targetId,
      }),
    );
    return true;
  }

  if (!rawTargetId) return true;
  const expiresAt = expiryFromValue(interaction.values[0] ?? "");
  if (expiresAt === undefined) return true;

  try {
    await host.permitRepo.assignPermit(
      host.guildId,
      permitId,
      targetType,
      rawTargetId,
      interaction.user.id,
      expiresAt,
      { privileged: isBotOwner(interaction.user.id) },
    );
    await interaction.update(await host.detailCard(permitId));
    await interaction.followUp(
      ephemeralCard(
        makeSuccessCard(
          "Permit assigned",
          `Assigned **#${permit.number} ${permit.name}** to ${targetMention(
            targetType,
            rawTargetId,
          )}.`,
        ),
      ),
    );
  } catch (error: unknown) {
    await replyEphemeralError(
      interaction,
      "Assign Failed",
      `Could not assign the permit: ${errorMessage(error)}`,
    );
  }
  return true;
}
