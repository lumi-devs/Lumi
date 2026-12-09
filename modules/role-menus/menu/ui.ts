import {
  type CardAccent,
  type CardReply,
  type CardRow,
  type CardSection,
  createActionButton,
  createStringSelectMenu,
  formatTimestamp,
  makeCard,
  makeInfoCard,
  makeListCard,
  makeSuccessCard,
  makeWarningCard,
  paginatedCard,
  type Row,
  row,
} from "@lumi/ui";
import { ButtonStyle } from "discord.js";
import { RoleMenuIds } from "./ids.js";
import { formatTempDuration, type RoleMenuMode } from "./selection.js";

export type RoleMenuStyle = "buttons" | "select";

export interface MenuGroup {
  readonly id: string;
  readonly guildId: string;
  readonly name: string;
  readonly description: string | null;
  readonly mode: string;
  readonly requireOne: boolean;
  readonly autoToggle: boolean;
  readonly maxSelections: number | null;
  readonly tempDurationSeconds: number | null;
}

export interface MenuOption {
  readonly id: string;
  readonly groupId: string;
  readonly roleId: string;
  readonly label: string;
  readonly emoji: string | null;
  readonly description: string | null;
  readonly position: number;
}

export interface TempRoleEntry {
  readonly userId: string;
  readonly roleId: string;
  readonly expiresAt: Date;
}

export interface MenuCardOptions {
  readonly subtitle?: string;
  readonly footer?: string;
  readonly accent?: CardAccent;
  readonly disabled?: boolean;
  readonly tempRoles?: readonly TempRoleEntry[];
  readonly actions?: readonly Row[];
}

const OptionsShown = 4;
const TempRolesShown = 4;

export function groupMode(group: MenuGroup): RoleMenuMode {
  return group.mode === "single" ? "single" : "multiple";
}

export function selectionLimitLabel(group: MenuGroup): string {
  if (group.mode === "single") return "One role";
  if (group.maxSelections && group.maxSelections > 0) {
    return `Up to ${group.maxSelections} roles`;
  }
  return "Any number of roles";
}

function overflow(count: number, noun: string): string {
  return `-# ${count} more ${noun}${count === 1 ? "" : "s"}.`;
}

function optionLine(option: MenuOption): string {
  const emoji = option.emoji ? `${option.emoji} ` : "";
  const description = option.description ? ` — ${option.description}` : "";
  return `• ${emoji}**${option.label}** — <@&${option.roleId}>${description}`;
}

function tempRoleLine(entry: TempRoleEntry): string {
  return `• <@${entry.userId}> — <@&${entry.roleId}> · expires ${formatTimestamp(entry.expiresAt, "R")}`;
}

function detailsRows(group: MenuGroup, style: RoleMenuStyle): CardRow[] {
  return [
    {
      label: "Selection",
      value: `${selectionLimitLabel(group)}${group.requireOne ? " · at least one required" : ""}`,
    },
    { label: "Temporary", value: formatTempDuration(group.tempDurationSeconds) },
    {
      label: "Removing",
      value:
        style === "buttons"
          ? group.autoToggle
            ? "Press the same button again"
            : "Ask staff to remove it"
          : group.requireOne
            ? "Clear the selection to a minimum of one"
            : "Submit an empty selection",
    },
  ];
}

export function optionsBody(
  group: MenuGroup,
  options: readonly MenuOption[],
  style: RoleMenuStyle,
): readonly CardSection[] {
  const visible = options.slice(0, OptionsShown);
  return [
    {
      rows: [group.description ?? "Choose the roles you want below."],
    },
    {
      label: "Details",
      rows: detailsRows(group, style),
    },
    {
      label: `Options · ${options.length}`,
      rows: [
        ...visible.map(optionLine),
        ...(options.length > visible.length
          ? [overflow(options.length - visible.length, "option")]
          : []),
      ],
    },
  ];
}

function selectMaxValues(
  group: MenuGroup,
  options: readonly MenuOption[],
): number {
  if (group.mode === "single") return 1;
  return Math.max(
    1,
    Math.min(
      options.length,
      group.maxSelections && group.maxSelections > 0
        ? group.maxSelections
        : options.length,
      25,
    ),
  );
}

function selectRow(
  group: MenuGroup,
  options: readonly MenuOption[],
  currentRoleIds: readonly string[],
  disabled = false,
): Row {
  return row(
    createStringSelectMenu({
      customId: RoleMenuIds.select(group.id),
      placeholder: "Choose your roles...",
      disabled,
      minValues: group.requireOne ? 1 : 0,
      maxValues: selectMaxValues(group, options),
      options: options.map((option) => ({
        label: option.label,
        value: option.id,
        description: option.description ?? undefined,
        emoji: option.emoji ?? undefined,
        default: currentRoleIds.includes(option.roleId),
      })),
    }),
  );
}

function actionRowsFor(
  group: MenuGroup,
  options: readonly MenuOption[],
  style: RoleMenuStyle,
  currentRoleIds: readonly string[],
  disabled = false,
): Row[] {
  if (style === "select") {
    return [selectRow(group, options, currentRoleIds, disabled)];
  }
  const rows: Row[] = [];
  for (let index = 0; index < options.length; index += 5) {
    const slice = options.slice(index, index + 5);
    rows.push(
      row(
        ...slice.map((option) =>
          createActionButton({
            customId: RoleMenuIds.button(group.id, option.id),
            label: option.label,
            emoji: option.emoji ?? undefined,
            style: ButtonStyle.Secondary,
            disabled,
          }),
        ),
      ),
    );
  }
  return rows;
}

export function buildRoleMenuCard(
  group: MenuGroup,
  options: readonly MenuOption[],
  style: RoleMenuStyle,
  currentRoleIds: readonly string[],
  opts: MenuCardOptions = {},
): CardReply {
  return makeCard(opts.accent ?? "info", `🎭 ${group.name}`, optionsBody(group, options, style), {
    subtitle:
      opts.subtitle ??
      (style === "select"
        ? "Pick the roles you want, then submit"
        : "Press a button to claim a role"),
    footer: opts.footer,
    separatorAboveActionRows: true,
    actionRows: actionRowsFor(
      group,
      options,
      style,
      currentRoleIds,
      opts.disabled ?? false,
    ),
  });
}

export function previewCard(
  group: MenuGroup,
  options: readonly MenuOption[],
  style: RoleMenuStyle,
): CardReply {
  return buildRoleMenuCard(group, options, style, [], {
    subtitle: "Preview · exactly what members will see",
    footer: "Preview only. Publish with `/role-menu post` when it looks right.",
    disabled: true,
  });
}

export function menuSummaryCard(
  group: MenuGroup,
  options: readonly MenuOption[],
  title: string,
  opts: MenuCardOptions = {},
): CardReply {
  const visible = options.slice(0, OptionsShown);
  const tempRoles = opts.tempRoles ?? [];
  const sections: CardSection[] = [
    {
      label: "Menu",
      rows: [
        {
          label: "Mode",
          value:
            groupMode(group) === "single" ? "One role at a time" : "Multiple roles",
        },
        { label: "Limit", value: selectionLimitLabel(group) },
        { label: "Requirements", value: group.requireOne ? "At least one role" : "None" },
        {
          label: "Buttons",
          value: group.autoToggle
            ? "Same button removes the role"
            : "Staff remove roles",
        },
        { label: "Temporary", value: formatTempDuration(group.tempDurationSeconds) },
      ],
    },
    {
      label: `Roles · ${options.length}`,
      rows:
        visible.length > 0
          ? [
              ...visible.map(
                (option) =>
                  `• ${option.emoji ? `${option.emoji} ` : ""}**${option.label}** — <@&${option.roleId}>`,
              ),
              ...(options.length > visible.length
                ? [overflow(options.length - visible.length, "role")]
                : []),
            ]
          : ["No roles added yet."],
    },
    {
      label: `Temporary roles${tempRoles.length > 0 ? ` · ${tempRoles.length}` : ""}`,
      rows:
        group.tempDurationSeconds && group.tempDurationSeconds > 0
          ? tempRoles.length > 0
            ? [
                ...tempRoles.slice(0, TempRolesShown).map(tempRoleLine),
                ...(tempRoles.length > TempRolesShown
                  ? [overflow(tempRoles.length - TempRolesShown, "holder")]
                  : []),
              ]
            : ["None active."]
          : ["Off · roles stay until removed"],
    },
  ];

  return makeCard(opts.accent ?? "info", title, sections, {
    subtitle: opts.subtitle ?? group.name,
    footer: opts.footer,
    separatorAboveActionRows: true,
    actionRows: opts.actions ?? [],
  });
}

function changeSections(
  addedRoleIds: readonly string[],
  removedRoleIds: readonly string[],
  refreshedRoleIds: readonly string[],
): CardSection[] {
  const rows: string[] = [];
  if (addedRoleIds.length > 0) {
    rows.push(`**Added** ${addedRoleIds.map((id) => `<@&${id}>`).join(", ")}`);
  }
  if (removedRoleIds.length > 0) {
    rows.push(
      `**Removed** ${removedRoleIds.map((id) => `<@&${id}>`).join(", ")}`,
    );
  }
  if (refreshedRoleIds.length > 0) {
    rows.push(
      `**Expiry refreshed** ${refreshedRoleIds.map((id) => `<@&${id}>`).join(", ")}`,
    );
  }
  return rows.length > 0 ? [{ label: "Change", rows }] : [];
}

export interface SelectionOutcome {
  readonly addedRoleIds: readonly string[];
  readonly removedRoleIds: readonly string[];
  readonly refreshedRoleIds: readonly string[];
  readonly temporary: boolean;
}

export function selectionSuccessCard(
  group: MenuGroup,
  outcome: SelectionOutcome,
): CardReply {
  const changed =
    outcome.addedRoleIds.length > 0 ||
    outcome.removedRoleIds.length > 0 ||
    outcome.refreshedRoleIds.length > 0;
  if (!changed) {
    return makeInfoCard(`🎭 ${group.name}`, [
      {
        label: "Result",
        value: "Your roles already match this menu, so nothing changed.",
      },
    ]);
  }
  return makeSuccessCard(
    `🎭 ${group.name}`,
    [
      ...changeSections(
        outcome.addedRoleIds,
        outcome.removedRoleIds,
        outcome.refreshedRoleIds,
      ),
      ...(outcome.temporary
        ? [
            {
              label: "Expiry",
              rows: [`Roles expire after **${formatTempDuration(group.tempDurationSeconds)}**.`],
            },
          ]
        : []),
    ],
    { subtitle: group.description ?? undefined },
  );
}

export function selectionResultCard(
  group: MenuGroup,
  options: readonly MenuOption[],
  currentRoleIds: readonly string[],
  outcome: SelectionOutcome,
): CardReply {
  const held =
    currentRoleIds.length > 0
      ? currentRoleIds.map((id) => `<@&${id}>`).join(", ")
      : "None";
  return makeCard("info", `🎭 ${group.name}`, [
    {
      label: "Your roles",
      rows: [held],
    },
    ...changeSections(
      outcome.addedRoleIds,
      outcome.removedRoleIds,
      outcome.refreshedRoleIds,
    ),
    ...(outcome.temporary
      ? [
          {
            label: "Expiry",
            rows: [`Roles expire after **${formatTempDuration(group.tempDurationSeconds)}**.`],
          },
        ]
      : []),
  ], {
    subtitle: "Pick the roles you want, then submit",
    separatorAboveActionRows: true,
    actionRows: [selectRow(group, options, currentRoleIds)],
  });
}

export function selectionErrorCard(
  group: MenuGroup,
  message: string,
): CardReply {
  return makeWarningCard(`🎭 ${group.name}`, [
    { rows: [message] },
    { label: "Effect", rows: ["No roles were changed."] },
  ]);
}

export function roleMenuListCard(
  lines: readonly string[],
  prefix: string,
  page = 0,
  totalPages = 1,
  pageCustomId?: string,
): CardReply {
  if (totalPages > 1 && pageCustomId) {
    return paginatedCard("🎭 Role menus", [{ rows: [...lines] }], {
      accent: "info",
      page,
      totalPages,
      pageCustomId,
      footer: `Publish one with ${prefix}role-menu post.`,
    });
  }
  return makeListCard("🎭 Role menus", [...lines], {
    subtitle: "Self-service role pickers posted in your channels",
    footer: `Publish one with ${prefix}role-menu post.`,
  });
}
