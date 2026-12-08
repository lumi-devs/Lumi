import type { EvaluatedPermit, PermitTierExplanation } from "@lumi/permits";
import {
  type CardReply,
  type CardRow,
  type CardSection,
  settingsCard,
  statusGlyph,
} from "@lumi/ui";
import type {
  ActionRowBuilder,
  MessageActionRowComponentBuilder,
} from "discord.js";

const MaxTierRows = 5;
const MaxListRows = 5;
const NodesPerRow = 3;

const verdictGlyph = (verdict: PermitTierExplanation["verdict"]): string =>
  statusGlyph(
    verdict === "allow" ? "done" : verdict === "deny" ? "failed" : "paused",
  );

const verdictLabel = (verdict: PermitTierExplanation["verdict"]): string => {
  if (verdict === "allow") return "Allowed";
  if (verdict === "deny") return "Denied";
  return "No explicit permit";
};

const formatNodeList = (nodes: readonly string[]): string =>
  nodes.map((node) => `\`${node}\``).join(" · ");

export function nodeRows(nodes: readonly string[]): CardRow[] {
  const rows: CardRow[] = [];
  for (let index = 0; index < nodes.length; index += NodesPerRow) {
    if (rows.length === MaxListRows - 1 && nodes.length > index + NodesPerRow) {
      const hidden = nodes.length - index;
      rows.push({ value: `-# ${hidden} more not shown.` });
      break;
    }
    rows.push({ value: formatNodeList(nodes.slice(index, index + NodesPerRow)) });
  }
  return rows.slice(0, MaxListRows);
}

interface ExplanationCardOptions {
  userId: string;
  node: string;
  channelId: string | undefined;
  actionRows: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

interface AllExplanationCardOptions {
  userId: string;
  actionRows: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

export function explanationCard(
  result: EvaluatedPermit,
  options: ExplanationCardOptions,
): CardReply {
  const tiers: CardRow[] = result.rows.slice(0, MaxTierRows).map((tier) => ({
    label: tier.tier,
    value: `${verdictGlyph(tier.verdict)} ${verdictLabel(tier.verdict)}${
      tier.detail ? ` · ${tier.detail}` : ""
    }`,
  }));
  if (result.rows.length > MaxTierRows) {
    tiers.push({
      value: `-# ${result.rows.length - MaxTierRows} more tiers not shown.`,
    });
  }

  const facts: CardRow[] = [
    { label: "Member", value: `<@${options.userId}>` },
    { label: "Node", value: `\`${options.node}\`` },
    ...(options.channelId === undefined
      ? []
      : [{ label: "Channel", value: `<#${options.channelId}>` }]),
    {
      label: "Result",
      value: `${verdictGlyph(result.allowed ? "allow" : "deny")} ${
        result.allowed ? "Allowed" : "Denied"
      }`,
    },
  ];

  return settingsCard(
    "Permission check",
    "How this node resolves for one member.",
    [
      { rows: facts },
      {
        label: "Tiers",
        rows:
          tiers.length > 0 ? tiers : ["No permit tiers matched this node."],
      },
    ],
    options.actionRows,
    {
      accent: result.allowed ? "success" : "danger",
      breadcrumbs: ["Admin", "Permits", "Explain"],
      footer: options.node,
    },
  );
}

export function allExplanationCard(
  results: Map<string, EvaluatedPermit>,
  options: AllExplanationCardOptions,
): CardReply {
  const allowed: string[] = [];
  const denied: string[] = [];
  const passed: string[] = [];

  for (const [node, result] of results) {
    if (result.allowed) {
      allowed.push(node);
    } else if (result.rows.some((tier) => tier.verdict === "deny")) {
      denied.push(node);
    } else {
      passed.push(node);
    }
  }

  const sections: CardSection[] = [
    {
      label: "Summary",
      rows: [
        { label: "Allowed", value: String(allowed.length) },
        { label: "Denied", value: String(denied.length) },
        { label: "No explicit permit", value: String(passed.length) },
      ],
    },
  ];
  if (denied.length > 0) {
    sections.push({ label: "Denied nodes", rows: nodeRows(denied) });
  }
  if (allowed.length > 0 && sections.length < 3) {
    sections.push({ label: "Allowed nodes", rows: nodeRows(allowed) });
  }

  return settingsCard(
    "Permission check",
    `Every node evaluated for <@${options.userId}>.`,
    sections,
    options.actionRows,
    {
      accent: denied.length > 0 ? "warning" : "success",
      breadcrumbs: ["Admin", "Permits", "Explain"],
      footer: `${results.size} nodes · ${
        passed.length > 0
          ? `${passed.length} passed without an explicit permit`
          : "every node matched a permit"
      }`,
    },
  );
}
