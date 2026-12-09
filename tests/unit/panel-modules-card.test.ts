import type { ModuleSummary } from "@lumi/module-runtime";
import { describe, expect, it } from "vitest";
import { renderModules } from "../../src/admin/panel/moduleList.js";
import { baseBotServices } from "./fixtures/botServices.js";

const interaction = {
  guildId: "123456789012345678",
  guild: { iconURL: () => null },
  user: { id: "1" },
} as never;

const categories = [
  "Community",
  "Logging",
  "Moderation",
  "Role menus",
  "Roles",
  "Security",
  "Utility",
];

function modules(count: number): ModuleSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `module-${index}`,
    displayName: `Module ${index}`,
    emoji: "🧩",
    description: `Description for module ${index}`,
    version: "1.0.0",
    category: categories[index % categories.length]!,
    configFields: [],
    configKey: undefined,
    origin: index % 3 === 0 ? ("addon" as const) : ("bundled" as const),
  }));
}

interface Node {
  readonly components?: readonly Node[];
  readonly accessory?: Node;
}

function count(nodes: readonly Node[]): number {
  return nodes.reduce(
    (total, node) =>
      total +
      1 +
      count(node.components ?? []) +
      (node.accessory ? 1 + count(node.accessory.components ?? []) : 0),
    0,
  );
}

function cardCount(card: { components: readonly { toJSON: () => unknown }[] }) {
  const json = card.components[0]!.toJSON() as Node;
  return 1 + count(json.components ?? []);
}

describe("modules panel card", () => {
  it("stays within Discord's 40-component limit on every page", async () => {
    const summaries = modules(29);
    const services = baseBotServices({
      moduleLoader: {
        isEnabled: () => true,
        getModule: () => undefined,
        listGlobal: () => summaries,
      },
    });

    for (let page = 0; page < 10; page += 1) {
      const card = await renderModules(interaction, services, page);
      expect(cardCount(card)).toBeLessThanOrEqual(40);
      expect(JSON.stringify(card)).not.toContain("Message truncated.");
    }
  });

  it("keeps pagination reachable for a full catalogue", async () => {
    const services = baseBotServices({
      moduleLoader: {
        isEnabled: () => true,
        getModule: () => undefined,
        listGlobal: () => modules(29),
      },
    });

    const card = await renderModules(interaction, services, 0);
    const json = JSON.stringify(card);
    expect(json).toContain("lumi:mods:next:1");
    expect(json).toContain("lumi:mods:jump");
  });
});
