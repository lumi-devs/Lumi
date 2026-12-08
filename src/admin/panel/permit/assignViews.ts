import {
  buildSafeActionRows,
  type CardReply,
  createBackButton,
  createChannelSelectMenu,
  createRoleSelectMenu,
  createStringSelectMenu,
  createUserSelectMenu,
  makeCard,
  row,
} from "@lumi/ui";
import { formatPermitNodeLines } from "../../../core/permitNodes.js";
import {
  targetMention,
  targetTypeLabel,
} from "../../permits/format.js";

import type { AssignFlow, PermitCardContext } from "./host.js";

export function explainCard(): CardReply {
  const actionRows = buildSafeActionRows([
    row(
      createUserSelectMenu({
        customId: "permit_explain_user",
        placeholder: "Member to check",
        minValues: 1,
        maxValues: 1,
      }),
    ),
    row(createBackButton("permit_back_main", "Back to permits")),
  ]);

  return makeCard(
    undefined,
    "Explain permission check",
    [
      "**Member** — None",
      "-# Pick a member to evaluate every permission node at once.",
    ],
    {
      breadcrumbs: ["Admin", "Permits", "Explain"],
      footer: "All nodes",
      actionRows,
    },
  );
}

export async function assignCard(
  context: PermitCardContext,
  flow: AssignFlow,
): Promise<CardReply> {
  const permit = await context.permitRepo.getPermit(
    context.guildId,
    flow.permitId,
  );
  if (!permit) return context.missingPermitCard();

  const targetRow =
    flow.targetType === "USER" || permit.builtin
      ? row(
          createUserSelectMenu({
            customId: `permit_assign_target:${permit.id}:${flow.targetType}`,
            placeholder: "Select a member",
            minValues: 1,
            maxValues: 1,
          }),
        )
      : flow.targetType === "ROLE"
        ? row(
            createRoleSelectMenu({
              customId: `permit_assign_target:${permit.id}:${flow.targetType}`,
              placeholder: "Select a role",
              minValues: 1,
              maxValues: 1,
            }),
          )
        : row(
            createChannelSelectMenu({
              customId: `permit_assign_target:${permit.id}:${flow.targetType}`,
              placeholder: "Select a channel",
              minValues: 1,
              maxValues: 1,
            }),
          );

  return makeCard(
    undefined,
    `Assign #${permit.number} ${permit.name}`,
    [
      `**Nodes**\n${formatPermitNodeLines(permit.nodes, 5)}`,
      `**Polarity** ${permit.polarity}`,
      ...(permit.builtin
        ? ["-# Built-in permits can only be assigned to users."]
        : [
            `**Target type** ${targetTypeLabel(flow.targetType)}`,
            "-# Pick a target type, then select the target. Expiry is chosen next.",
          ]),
    ],
    {
      breadcrumbs: ["Admin", "Permits", permit.name, "Assign"],
      footer: undefined,
      actionRows: buildSafeActionRows([
        ...(permit.builtin
          ? []
          : [
              row(
                createStringSelectMenu({
                  customId: `permit_assign_type:${permit.id}`,
                  placeholder: "Target type",
                  options: [
                    {
                      label: "User",
                      value: "USER",
                      description: "Assign to one member",
                      default: flow.targetType === "USER",
                    },
                    {
                      label: "Role",
                      value: "ROLE",
                      description: "Assign to everyone with a role",
                      default: flow.targetType === "ROLE",
                    },
                    {
                      label: "Channel",
                      value: "CHANNEL",
                      description: "Assign inside one channel",
                      default: flow.targetType === "CHANNEL",
                    },
                  ],
                }),
              ),
            ]),
        targetRow,
        row(createBackButton(`permit_view:${permit.id}`, "Back to permit")),
      ]),
    },
  );
}

export async function assignExpiryCard(
  context: PermitCardContext,
  flow: AssignFlow,
): Promise<CardReply> {
  const permit = await context.permitRepo.getPermit(
    context.guildId,
    flow.permitId,
  );
  if (!permit) return context.missingPermitCard();
  if (flow.targetId === undefined) return assignCard(context, flow);

  return makeCard(
    undefined,
    `Assign #${permit.number} ${permit.name}`,
    [
      `**Target** ${targetMention(flow.targetType, flow.targetId)}`,
      `**Nodes**\n${formatPermitNodeLines(permit.nodes, 5)}`,
      `**Polarity** ${permit.polarity}`,
      "-# Select when this assignment should expire.",
    ],
    {
      breadcrumbs: ["Admin", "Permits", permit.name, "Assign"],
      footer: undefined,
      actionRows: buildSafeActionRows([
        row(
          createStringSelectMenu({
            customId: `permit_assign_expiry:${permit.id}:${flow.targetType}:${flow.targetId}`,
            placeholder: "Expiry",
            options: [
              {
                label: "Never",
                value: "never",
                description: "Keep this assignment until removed",
              },
              {
                label: "1 hour",
                value: "1h",
                description: "Expire after one hour",
              },
              {
                label: "1 day",
                value: "1d",
                description: "Expire after one day",
              },
              {
                label: "7 days",
                value: "7d",
                description: "Expire after one week",
              },
              {
                label: "30 days",
                value: "30d",
                description: "Expire after thirty days",
              },
            ],
          }),
        ),
        row(createBackButton(`permit_view:${permit.id}`, "Back to permit")),
      ]),
    },
  );
}
