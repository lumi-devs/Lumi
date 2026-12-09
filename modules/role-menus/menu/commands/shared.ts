import type { ModuleServices } from "@lumi/module-kit";
import { DefaultPrefix } from "@lumi/module-kit";
import { ephemeralCard, makeErrorCard } from "@lumi/ui";
import type { ChatInputCommandInteraction } from "discord.js";
import { MaxTempDurationSeconds } from "../config.js";
import { formatTempDuration } from "../selection.js";
import { findGroup, type GroupRecord } from "../service.js";
import { groupMode } from "../ui.js";

export const ModuleName = "role-menus";
export const PermitNode = "rolemenu.manage";

export interface PrefixAwareInteraction extends ChatInputCommandInteraction {
  readonly prefix?: string;
}

export async function commandPrefix(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  guildId: string,
): Promise<string> {
  const fromInvocation = (interaction as PrefixAwareInteraction).prefix;
  if (fromInvocation) return fromInvocation;
  const stored = await services.config
    .get(guildId, "prefix")
    .catch(() => null);
  return typeof stored === "string" && stored.length > 0
    ? stored
    : DefaultPrefix;
}

export function missingGuildCard() {
  return makeErrorCard("Server only", [
    { label: "Why", value: "Role menus are posted in server channels." },
    { label: "Next", value: "Run `/role-menu list` inside a server." },
  ]);
}

export function disabledCard() {
  return makeErrorCard("Role menus are off", [
    {
      label: "Why",
      value: "An admin turned the Role Menus module off.",
    },
    { label: "Next", value: "Enable it in `/lumi`, then try again." },
  ]);
}

export async function resolveGroupOrReply(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  reference: string,
): Promise<GroupRecord | null> {
  const group = await findGroup(services, interaction.guildId!, reference);
  if (!group) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("No menu with that name", [
          { label: "Name", value: `\`${reference}\`` },
          {
            label: "Next",
            value: "Run `/role-menu list` to see the menus in this server.",
          },
        ]),
      ),
    );
    return null;
  }
  return group;
}

export function normalizeMax(
  raw: number | null,
  fallback: number,
): number | null {
  const value = raw ?? fallback;
  return value > 0 ? value : null;
}

export function normalizeTemp(
  raw: number | null,
  fallback: number,
): number | null {
  const value = raw ?? fallback;
  if (value <= 0) return null;
  return Math.min(value, MaxTempDurationSeconds);
}

export function validationForTemp(value: number | null): string | null {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < 1) {
    return "Temporary duration must be at least 1 second, or 0 for permanent.";
  }
  if (value > MaxTempDurationSeconds) {
    return "Temporary duration cannot exceed 30 days.";
  }
  return null;
}

export async function deleteGroupTempRoles(
  services: ModuleServices,
  guildId: string,
  groupId: string,
  roleId?: string,
): Promise<number> {
  const tempRoles = await services.db.roleMenus
    .listGroupTempRoles(groupId, 1_000)
    .catch(() => []);
  const matching = roleId
    ? tempRoles.filter((row) => row.roleId === roleId)
    : tempRoles;
  for (const row of matching) {
    await services.db.roleMenus
      .deleteTempRole(guildId, row.userId, row.roleId)
      .catch(() => undefined);
  }
  return matching.length;
}

export function validationForMax(value: number | null): string | null {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < 1 || value > 25) {
    return "Maximum selections must be between 1 and 25, or 0 for unlimited.";
  }
  return null;
}

export function groupSummary(
  group: Omit<GroupRecord, "options"> & {
    readonly options: readonly unknown[];
  },
): string {
  const options = group.options.length;
  const parts = [
    groupMode(group) === "single"
      ? "one role"
      : group.maxSelections && group.maxSelections > 0
        ? `up to ${group.maxSelections} roles`
        : "any number of roles",
    `${options} option${options === 1 ? "" : "s"}`,
    formatTempDuration(group.tempDurationSeconds),
  ];
  if (group.requireOne) parts.push("at least one required");
  if (group.autoToggle) parts.push("press again to remove");
  return `**${group.name}** — ${parts.join(" · ")}`;
}
