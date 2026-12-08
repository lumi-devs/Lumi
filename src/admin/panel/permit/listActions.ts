import { errorMessage } from "@lumi/module-kit";
import { ephemeralCard, makeErrorCard, makeSuccessCard } from "@lumi/ui";
import { parsePermitId, replyEphemeralError } from "../common.js";
import { showEditModal } from "./editDialog.js";
import type { PermitHost } from "./host.js";
import { missingPermitCard } from "./listViews.js";

function pageFrom(raw: string): number {
  const page = Number(raw);
  return Number.isNaN(page) ? 0 : page;
}

export async function handleListAction(
  host: PermitHost,
  customId: string,
): Promise<boolean> {
  const interaction = host.interaction;

  if (customId === "permit_back_main") {
    await interaction.update(await host.mainCard(0));
    return true;
  }

  if (customId === "permit_reorder") {
    await interaction.update(await host.reorderCard(0));
    return true;
  }

  if (customId.startsWith("permit_reorder_page:")) {
    const [, direction, rawPage] = customId.split(":");
    if (direction === "prev" || direction === "next") {
      await interaction.update(await host.reorderCard(pageFrom(rawPage)));
    }
    return true;
  }

  if (customId.startsWith("permit_move:")) {
    const [, direction, rawId, rawPage] = customId.split(":");
    if (direction !== "up" && direction !== "down") return true;
    const permitId = parsePermitId(rawId);
    if (permitId === null) return true;
    await host.permitRepo.movePermit(host.guildId, permitId, direction);
    await interaction.update(await host.reorderCard(pageFrom(rawPage)));
    return true;
  }

  if (customId.startsWith("permit_page:")) {
    const [, direction, rawPage] = customId.split(":");
    if (direction === "prev" || direction === "next") {
      await interaction.update(await host.mainCard(pageFrom(rawPage)));
    }
    return true;
  }

  if (customId.startsWith("permit_view:")) {
    const permitId = parsePermitId(customId.split(":")[1]);
    if (permitId === null) return true;
    await interaction.update(await host.detailCard(permitId));
    return true;
  }

  if (customId.startsWith("permit_edit:")) {
    const permitId = parsePermitId(customId.split(":")[1]);
    if (permitId === null) return true;
    await showEditModal(host, permitId);
    return true;
  }

  if (customId.startsWith("permit_delete:")) {
    const permitId = parsePermitId(customId.split(":")[1]);
    if (permitId === null) return true;
    await interaction.update(await host.deleteCard(permitId));
    return true;
  }

  if (customId.startsWith("permit_confirm_delete:")) {
    const permitId = parsePermitId(customId.split(":")[1]);
    if (permitId === null) return true;
    await handleConfirmDelete(host, permitId);
    return true;
  }

  return false;
}

export async function handleListSelect(
  host: PermitHost,
  customId: string,
): Promise<boolean> {
  if (customId !== "permit_select") return false;
  const interaction = host.interaction;
  if (!interaction.isStringSelectMenu()) return true;
  const permitId = parsePermitId(interaction.values[0]);
  if (permitId === null) return true;
  await interaction.update(await host.detailCard(permitId));
  return true;
}

async function handleConfirmDelete(
  host: PermitHost,
  permitId: number,
): Promise<void> {
  const interaction = host.interaction;

  const permit = await host.permitRepo.getPermit(host.guildId, permitId);
  if (!permit) {
    await interaction.update(missingPermitCard());
    return;
  }
  if (!host.canManagePrivilegedPermit(permit)) {
    await interaction.update(host.privilegedPermitError());
    return;
  }

  if (permit.builtin) {
    await interaction.update(
      makeErrorCard(
        "Built-in permit",
        "Built-in permits cannot be deleted. Remove its assignments instead.",
      ),
    );
    return;
  }

  try {
    await host.permitRepo.deletePermit(host.guildId, permitId);
    await interaction.update(await host.mainCard(0));
    await interaction.followUp(
      ephemeralCard(
        makeSuccessCard(
          "Permit deleted",
          `**#${permit.number} ${permit.name}** and its ${permit.assignments.length === 1 ? "1 assignment" : `${permit.assignments.length} assignments`} were removed.`,
        ),
      ),
    );
  } catch (error: unknown) {
    await replyEphemeralError(
      interaction,
      "Delete Failed",
      `Could not delete the permit: ${errorMessage(error)}`,
    );
  }
}
