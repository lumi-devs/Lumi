import { type PermitAssignment, whitelistScopeLabel } from "@lumi/permits";
import {
  buildSafeActionRows,
  type CardReply,
  type CardRow,
  type CardSection,
  confirmCard,
  createActionButton,
  createBackButton,
  createStringSelectMenu,
  makeEmptyCard,
  makeErrorCard,
  makeInfoCard,
  row,
  settingsCard,
} from "@lumi/ui";
import { ButtonStyle } from "discord.js";
import { formatPermitNodeLines } from "../../../core/permitNodes.js";
import {
  formatTimestamp,
  targetMention,
  targetTypeLabel,
} from "../../permits/format.js";
import { cut } from "../common.js";
import type { PermitCardContext } from "./host.js";

const MaxAssignmentRows = 5;
const SelectOptionLimit = 25;
const ConditionPreviewLimit = 900;

function assignmentsFor(assignments: PermitAssignment[]): PermitAssignment[] {
  return [...assignments].sort(
    (left, right) => left.grantedAt.getTime() - right.grantedAt.getTime(),
  );
}

export async function detailCard(
  context: PermitCardContext,
  permitId: number,
): Promise<CardReply> {
  const permit = await context.permitRepo.getPermit(context.guildId, permitId);
  if (!permit) return context.missingPermitCard();

  const assignments = assignmentsFor(permit.assignments);

  const facts: CardRow[] = [
    { label: "Nodes", value: formatPermitNodeLines(permit.nodes) },
    { label: "Polarity", value: permit.polarity },
    {
      label: "Expires",
      value: permit.expiresAt ? formatTimestamp(permit.expiresAt) : "Never",
    },
    {
      label: "Schedule",
      value: permit.schedule
        ? `\`${permit.schedule}\`${permit.timezone ? ` (${permit.timezone})` : ""}`
        : "None",
    },
    {
      label: "Whitelist",
      value:
        permit.whitelistScopes.length > 0
          ? permit.whitelistScopes.map(whitelistScopeLabel).join(", ")
          : "None",
    },
  ];

  const hidden = Math.max(0, assignments.length - MaxAssignmentRows);
  const assignmentRows: CardRow[] = assignments
    .slice(0, hidden > 0 ? MaxAssignmentRows - 1 : MaxAssignmentRows)
    .map((assignment) => ({
      label: targetMention(assignment.targetType, assignment.targetId),
      value: `${targetTypeLabel(assignment.targetType)}${
        assignment.expiresAt
          ? ` · until ${formatTimestamp(assignment.expiresAt)}`
          : ""
      }`,
    }));
  if (hidden > 0) {
    assignmentRows.push({
      value: `-# ${hidden} more assignment${hidden === 1 ? "" : "s"} not shown.`,
    });
  }

  const sections: CardSection[] = [
    { label: "Settings", rows: facts },
    {
      label: "Assignments",
      rows:
        assignmentRows.length > 0
          ? assignmentRows
          : ["No assignments yet. Use Assign below."],
    },
  ];
  if (permit.conditions) {
    sections.push({
      label: "Conditions",
      rows: [`\`\`\`json\n${cut(JSON.stringify(permit.conditions, null, 2), ConditionPreviewLimit)}\n\`\`\``],
    });
  }

  const canManagePrivileged = context.canManagePrivilegedPermit(permit);
  const actionRows = buildSafeActionRows([
    row(
      createActionButton({
        customId: `permit_assign:${permit.id}`,
        label: "Assign",
        style: ButtonStyle.Success,
        disabled: !canManagePrivileged,
      }),
      createActionButton({
        customId: `permit_unassign:${permit.id}`,
        label: "Unassign",
        style: ButtonStyle.Secondary,
        disabled: assignments.length === 0 || !canManagePrivileged,
      }),
      createActionButton({
        customId: `permit_edit:${permit.id}`,
        label: "Edit",
        style: ButtonStyle.Primary,
        disabled: permit.builtin || !canManagePrivileged,
      }),
      createActionButton({
        customId: `permit_delete:${permit.id}`,
        label: "Delete",
        style: ButtonStyle.Danger,
        disabled: permit.builtin || !canManagePrivileged,
      }),
    ),
    row(createBackButton("permit_back_main", "Back to permits")),
  ]);

  return settingsCard(
    permit.name,
    permit.builtin
      ? `Built-in permit · ${permit.polarity.toLowerCase()}s its nodes`
      : `Custom permit · ${permit.polarity.toLowerCase()}s its nodes`,
    sections,
    actionRows,
    {
      breadcrumbs: ["Admin", "Permits", permit.name],
      footer: `Permit #${permit.number}${
        assignments.length > 0
          ? ` · ${assignments.length} assignment${assignments.length === 1 ? "" : "s"}`
          : ""
      }`,
    },
  );
}

export async function unassignCard(
  context: PermitCardContext,
  permitId: number,
): Promise<CardReply> {
  const permit = await context.permitRepo.getPermit(context.guildId, permitId);
  if (!permit) return context.missingPermitCard();
  if (!context.canManagePrivilegedPermit(permit)) {
    return context.privilegedPermitError();
  }

  const assignments = assignmentsFor(permit.assignments);

  if (assignments.length === 0) {
    return makeEmptyCard(
      "No assignments",
      `**#${permit.number} ${permit.name}** has no assignments to remove.`,
      "Assign the permit first, then remove the assignment here.",
      {
        breadcrumbs: ["Admin", "Permits", permit.name],
        actionRows: buildSafeActionRows([
          row(createBackButton(`permit_view:${permit.id}`, "Back to permit")),
        ]),
      },
    );
  }

  const options = assignments.slice(0, SelectOptionLimit).map((assignment) => ({
    label: cut(
      `${targetTypeLabel(assignment.targetType)}: ${assignment.targetId}`,
      100,
    ),
    value: `${assignment.targetType}:${assignment.targetId}`,
    description: cut(
      assignment.expiresAt
        ? `Expires ${new Date(assignment.expiresAt).toISOString()}`
        : `Granted by ${assignment.grantedBy}`,
      100,
    ),
  }));

  const moreNotice =
    assignments.length > SelectOptionLimit
      ? `-# Only the first ${SelectOptionLimit} of ${assignments.length} assignments are listed.`
      : undefined;

  return makeInfoCard(
    `Remove assignment · #${permit.number} ${permit.name}`,
    moreNotice
      ? [moreNotice]
      : "Pick an assignment to remove from this permit.",
    {
      breadcrumbs: ["Admin", "Permits", permit.name, "Unassign"],
      divider: true,
      actionRows: buildSafeActionRows([
        row(
          createStringSelectMenu({
            customId: `permit_unassign_select:${permit.id}`,
            placeholder: "Select an assignment to remove",
            options,
          }),
        ),
        row(createBackButton(`permit_view:${permit.id}`, "Back to permit")),
      ]),
      footer: `${assignments.length} assignment${assignments.length === 1 ? "" : "s"}`,
    },
  );
}

export async function deleteCard(
  context: PermitCardContext,
  permitId: number,
): Promise<CardReply> {
  const permit = await context.permitRepo.getPermit(context.guildId, permitId);
  if (!permit) return context.missingPermitCard();
  if (!context.canManagePrivilegedPermit(permit)) {
    return context.privilegedPermitError();
  }

  if (permit.builtin) {
    return makeErrorCard(
      "Built-in permit",
      "Built-in permits cannot be deleted. Edit its assignments instead.",
      {
        breadcrumbs: ["Admin", "Permits", permit.name],
        actionRows: buildSafeActionRows([
          row(createBackButton(`permit_view:${permit.id}`, "Back to permit")),
        ]),
      },
    );
  }

  return confirmCard(
    "Delete permit",
    [
      `**#${permit.number} ${permit.name}** is deleted, along with ${permit.assignments.length === 1 ? "its 1 assignment" : `all ${permit.assignments.length} assignments`}.`,
      "Deleting cannot be undone. Commands that relied on this permit fall back to default access.",
    ],
    {
      confirmId: `permit_confirm_delete:${permit.id}`,
      cancelId: `permit_view:${permit.id}`,
      danger: true,
      confirmLabel: "Delete permit",
      cancelLabel: "Cancel",
      footer: `Permit #${permit.number}`,
    },
  );
}
