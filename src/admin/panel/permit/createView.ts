import {
  buildSafeActionRows,
  type CardReply,
  createActionButton,
  createBackButton,
  createStringSelectMenu,
  makeCard,
  row,
} from "@lumi/ui";
import { ButtonStyle } from "discord.js";
import {
  formatPermitNodeLines,
  namespaceLabel,
  nodeDescription,
  nodesInNamespace,
  permitNamespaces,
  suggestPermitName,
} from "../../../core/permitNodes.js";

import { createSubmitId } from "./draft.js";
import type { CreateFlow, PermitCardContext } from "./host.js";

const SelectOptionLimit = 25;

export async function createCard(
  context: PermitCardContext,
  flow: CreateFlow,
): Promise<CardReply> {
  const nodes = await context.creatableNodeCatalog();
  const namespaces = permitNamespaces(nodes).slice(0, SelectOptionLimit);
  const available = nodesInNamespace(nodes, flow.namespace).slice(
    0,
    SelectOptionLimit,
  );
  const selectedNodes = flow.nodes.slice(0, SelectOptionLimit);
  const suggestedName = suggestPermitName(flow.nodes, flow.polarity);

  const actionRows = buildSafeActionRows([
    ...(namespaces.length > 0
      ? [
          row(
            createStringSelectMenu({
              customId: "permit_create_namespace",
              placeholder: "Permission namespace",
              options: namespaces.map((namespace) => ({
                label: namespaceLabel(namespace),
                value: namespace,
                description: `${nodesInNamespace(nodes, namespace).length} node(s)`,
                default: namespace === flow.namespace,
              })),
            }),
          ),
        ]
      : []),
    ...(available.length > 0
      ? [
          row(
            createStringSelectMenu({
              customId: "permit_create_node",
              placeholder: "Permission nodes (select one or more)",
              minValues: 1,
              maxValues: available.length,
              options: available.map((node) => ({
                label: node,
                value: node,
                description: nodeDescription(node),
                default: flow.nodes.includes(node),
              })),
            }),
          ),
        ]
      : []),
    ...(selectedNodes.length > 0
      ? [
          row(
            createStringSelectMenu({
              customId: "permit_create_node_remove",
              placeholder: "Remove nodes from this permit",
              minValues: 1,
              maxValues: Math.max(1, selectedNodes.length),
              options: selectedNodes.map((node) => ({
                label: node,
                value: node,
                description: "Remove from this permit",
              })),
            }),
          ),
        ]
      : []),
    row(
      createStringSelectMenu({
        customId: "permit_create_polarity",
        placeholder: "Polarity",
        options: [
          {
            label: "Grant",
            value: "Grant",
            description: "Allow these permission nodes",
            default: flow.polarity === "Grant",
          },
          {
            label: "Deny",
            value: "Deny",
            description: "Block these permission nodes",
            default: flow.polarity === "Deny",
          },
        ],
      }),
    ),
    row(
      createActionButton({
        customId: createSubmitId(flow),
        label: "Create permit",
        style: ButtonStyle.Success,
        disabled: flow.nodes.length === 0,
      }),
      createActionButton({
        customId: "permit_create_name",
        label: "Name",
        style: ButtonStyle.Secondary,
        disabled: flow.nodes.length === 0,
      }),
      createActionButton({
        customId: "permit_create_clear",
        label: "Clear",
        style: ButtonStyle.Secondary,
        disabled: flow.nodes.length === 0,
      }),
      createBackButton("permit_back_main", "Back to permits"),
    ),
  ]);

  return makeCard(
    undefined,
    "Create permit",
    [
      `**Namespace** ${namespaceLabel(flow.namespace)}`,
      ...(flow.nodes.length === 0
        ? ["**Nodes** — None"]
        : [`**Nodes**\n${formatPermitNodeLines(flow.nodes, 10)}`]),
      `**Polarity** ${flow.polarity}`,
      `**Name** ${
        flow.name ??
        (suggestedName.length > 0
          ? `${suggestedName} *(suggested)*`
          : "None")
      }`,
      "-# One permit can hold multiple nodes. Selections accumulate across namespaces.",
    ],
    {
      breadcrumbs: ["Admin", "Permits", "Create"],
      footer: undefined,
      actionRows,
    },
  );
}
