import { ComponentType, type Message, type TopLevelComponent } from "discord.js";
import type { CreateFlow } from "./host.js";

export const CreateSubmitId = "permit_create_submit";

function actionRows(
  components: readonly TopLevelComponent[],
): TopLevelComponent[] {
  const rows: TopLevelComponent[] = [];
  for (const component of components) {
    if (component.type === ComponentType.Container) {
      rows.push(...component.components);
    } else {
      rows.push(component);
    }
  }
  return rows;
}

/**
 * Reads the permit wizard draft back out of the card itself: the namespace,
 * selected nodes, and polarity are rendered into the select components, and the
 * chosen name rides on the submit button's custom id. Nothing is stored
 * server-side, so any replica can continue the wizard.
 */
export function readCreateDraft(message: Message | null): CreateFlow | null {
  if (!message) return null;

  let namespace: string | null = null;
  let polarity: "Grant" | "Deny" = "Grant";
  let name: string | undefined;
  const nodes = new Set<string>();

  for (const row of actionRows(message.components)) {
    if (row.type !== ComponentType.ActionRow) continue;
    for (const component of row.components) {
      if (component.type === ComponentType.Button) {
        const customId = component.customId ?? "";
        if (customId === CreateSubmitId) {
          name = undefined;
        } else if (customId.startsWith(`${CreateSubmitId}:`)) {
          name = customId.slice(CreateSubmitId.length + 1) || undefined;
        }
        continue;
      }
      if (component.type !== ComponentType.StringSelect) continue;

      if (component.customId === "permit_create_namespace") {
        namespace =
          component.options.find((option) => option.default)?.value ?? null;
      } else if (component.customId === "permit_create_node") {
        for (const option of component.options) {
          if (option.default) nodes.add(option.value);
        }
      } else if (component.customId === "permit_create_node_remove") {
        for (const option of component.options) {
          nodes.add(option.value);
        }
      } else if (component.customId === "permit_create_polarity") {
        const value = component.options.find((option) => option.default)?.value;
        if (value === "Grant" || value === "Deny") polarity = value;
      }
    }
  }

  if (namespace === null) return null;
  return { kind: "create", namespace, nodes: Array.from(nodes), polarity, name };
}

export function createSubmitId(flow: CreateFlow): string {
  return flow.name === undefined
    ? CreateSubmitId
    : `${CreateSubmitId}:${flow.name}`;
}
