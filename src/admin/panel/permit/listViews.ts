import {
  buildSafeActionRows,
  type CardReply,
  createActionButton,
  createBackButton,
  createPaginationRow,
  createStringSelectMenu,
  formatPageFooter,
  makeCard,
  makeEmptyCard,
  makeErrorCard,
  row,
} from "@lumi/ui";
import { ButtonStyle } from "discord.js";
import { formatPermitNodes } from "../../../core/permitNodes.js";
import { formatTimestamp } from "../../permits/format.js";
import { cut } from "../common.js";
import { paginate } from "../pages.js";
import type { PermitCardContext } from "./host.js";

const PermitPageSize = 5;
const ReorderPageSize = 3;
const SelectOptionLimit = 25;

function listErrorCard(title: string, body: string): CardReply {
  return makeErrorCard(title, body, {
    breadcrumbs: ["Admin", "Permits"],
    actionRows: buildSafeActionRows([
      row(createBackButton("permit_back_main", "Back to permits")),
    ]),
  });
}

export function privilegedPermitError(): CardReply {
  return listErrorCard(
    "Bot owners only",
    "A permit with the `*` node can only be created, edited, assigned, or deleted by a bot owner.",
  );
}

export function missingPermitCard(): CardReply {
  return listErrorCard(
    "Permit not found",
    "That permit no longer exists in this server. Pick another one from the list.",
  );
}

export async function mainCard(
  context: PermitCardContext,
  page: number,
): Promise<CardReply> {
  const permits = await context.permitRepo.listPermits(context.guildId);

  if (permits.length === 0) {
    return makeEmptyCard(
      "No permits yet",
      "This server has no permits configured, so every command uses its default access.",
      "Create one with **Create permit** below.",
      {
        breadcrumbs: ["Admin", "Permits"],
        actionRows: buildSafeActionRows([
          row(
            createBackButton("lumi:permits", "Back to permits"),
            createActionButton({
              customId: "permit_create",
              label: "Create permit",
              style: ButtonStyle.Primary,
            }),
            createActionButton({
              customId: "permit_explain",
              label: "Explain check",
              style: ButtonStyle.Secondary,
            }),
          ),
        ]),
        footer: "0 permits",
      },
    );
  }

  const builtinCount = permits.filter((permit) => permit.builtin).length;
  const {
    items: visible,
    page: currentPage,
    totalPages,
  } = paginate(permits, page, PermitPageSize);

  const lines = visible.map((permit) => {
    const assigned = permit.assignments?.length ?? 0;
    const expiry = permit.expiresAt
      ? ` · expires ${formatTimestamp(permit.expiresAt)}`
      : "";
    return `**#${permit.number} ${permit.name}** — ${formatPermitNodes(permit.nodes, 2)} · ${permit.polarity} · ${assigned} assigned${expiry}${permit.builtin ? " · built-in" : ""}`;
  });

  const selectOptions = visible.slice(0, SelectOptionLimit).map((permit) => ({
    label: cut(
      `#${permit.number} ${permit.name}${permit.builtin ? " (built-in)" : ""}`,
      100,
    ),
    value: String(permit.id),
    description: cut(
      `${formatPermitNodes(permit.nodes, 2)} · ${permit.polarity}`,
      100,
    ),
  }));

  const actionRows = buildSafeActionRows([
    row(
      createStringSelectMenu({
        customId: "permit_select",
        placeholder: "Select a permit to manage",
        options: selectOptions,
      }),
    ),
    row(
      createBackButton("lumi:permits", "Back to permits"),
      createActionButton({
        customId: "permit_create",
        label: "Create permit",
        style: ButtonStyle.Primary,
      }),
      createActionButton({
        customId: "permit_explain",
        label: "Explain check",
        style: ButtonStyle.Secondary,
      }),
      createActionButton({
        customId: "permit_reorder",
        label: "Reorder",
        style: ButtonStyle.Secondary,
      }),
    ),
    ...(totalPages > 1
      ? [
          createPaginationRow({
            customIdPrefix: "permit_page",
            currentPage,
            totalPages,
          }),
        ]
      : []),
  ]);

  return makeCard(
    "info",
    "Permits",
    [
      ...lines,
      "-# Earlier permits are checked first. Select one to view or edit it.",
    ],
    {
      subtitle: `${builtinCount} built-in · ${permits.length - builtinCount} custom · ${permits.length} total`,
      breadcrumbs: ["Admin", "Permits"],
      footer: formatPageFooter(currentPage, totalPages, permits.length),
      actionRows,
    },
  );
}

export async function reorderCard(
  context: PermitCardContext,
  page: number,
): Promise<CardReply> {
  const permits = await context.permitRepo.listPermits(context.guildId);
  if (permits.length === 0) return mainCard(context, 0);

  const {
    items: visible,
    page: currentPage,
    totalPages,
  } = paginate(permits, page, ReorderPageSize);
  const start = currentPage * ReorderPageSize;
  const reorderable = permits.filter((permit) => !permit.builtin);

  const lines = visible.map((permit, index) => {
    return `**${start + index + 1} · #${permit.number} ${permit.name}** — ${formatPermitNodes(permit.nodes, 2)} · ${permit.polarity}${permit.builtin ? " · built-in" : ""}`;
  });

  const permitRows = visible.map((permit) => {
    const reorderIndex = reorderable.findIndex(
      (candidate) => candidate.id === permit.id,
    );
    const canReorder = !permit.builtin && reorderIndex !== -1;
    return row(
      createActionButton({
        customId: `permit_move:up:${permit.id}:${currentPage}`,
        label: "Up",
        style: ButtonStyle.Secondary,
        disabled: !canReorder || reorderIndex === 0,
      }),
      createActionButton({
        customId: `permit_move:down:${permit.id}:${currentPage}`,
        label: "Down",
        style: ButtonStyle.Secondary,
        disabled: !canReorder || reorderIndex === reorderable.length - 1,
      }),
      createActionButton({
        customId: `permit_view:${permit.id}`,
        label: "Open",
        style: ButtonStyle.Primary,
      }),
    );
  });

  const actionRows = buildSafeActionRows([
    ...permitRows,
    row(createBackButton("permit_back_main", "Back to permits")),
    ...(totalPages > 1
      ? [
          createPaginationRow({
            customIdPrefix: "permit_reorder_page",
            currentPage,
            totalPages,
          }),
        ]
      : []),
  ]);

  return makeCard(
    "info",
    "Reorder permits",
    [
      ...lines,
      "-# Permits are checked top to bottom. Use Up and Down to move one.",
      "-# Built-in permits are fixed and cannot be reordered.",
    ],
    {
      subtitle: "Earlier permits are evaluated first",
      breadcrumbs: ["Admin", "Permits", "Reorder"],
      footer: formatPageFooter(currentPage, totalPages, permits.length),
      actionRows,
    },
  );
}
