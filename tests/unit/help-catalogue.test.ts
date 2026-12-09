import type { CardReply } from "@lumi/ui";
import { describe, expect, it } from "vitest";
import {
  cataloguePages,
  commandPages,
  type HelpCatalogue,
  type HelpEntry,
  helpModuleLines,
  renderCatalogue,
  renderModuleHelp,
} from "../../src/core/help.ts";

interface JsonComponent {
  custom_id?: string;
  content?: string;
  label?: string;
  components?: JsonComponent[];
  accessory?: { custom_id?: string; label?: string };
}

const walk = (card: CardReply): JsonComponent[] => {
  const out: JsonComponent[] = [];
  const visit = (components: readonly JsonComponent[]): void => {
    for (const component of components) {
      out.push(component);
      if (component.components) visit(component.components);
    }
  };
  for (const container of card.components) {
    visit((container.toJSON() as unknown as { components: JsonComponent[] }).components);
  }
  return out;
};

const customIds = (card: CardReply): string[] =>
  walk(card)
    .flatMap((component) => [
      component.custom_id,
      component.accessory?.custom_id,
    ])
    .filter((id): id is string => typeof id === "string");

const textOf = (card: CardReply): string =>
  walk(card)
    .map((component) => component.content ?? "")
    .filter(Boolean)
    .join("\n");

interface CountNode {
  components?: readonly CountNode[];
  accessory?: CountNode;
}

const countNodes = (nodes: readonly CountNode[]): number =>
  nodes.reduce(
    (total, node) =>
      total +
      1 +
      countNodes(node.components ?? []) +
      (node.accessory ? 1 + countNodes(node.accessory.components ?? []) : 0),
    0,
  );

const componentCount = (card: CardReply): number =>
  card.components.reduce(
    (total, container) =>
      total +
      1 +
      countNodes((container.toJSON() as unknown as CountNode).components ?? []),
    0,
  );

const entry = (
  name: string,
  category: string,
  overrides: Partial<HelpEntry> = {},
): HelpEntry => ({
  name,
  displayName: name.toUpperCase(),
  emoji: "•",
  purpose: `${name} purpose`,
  category,
  enabled: true,
  commands: [{ name, description: `${name} command` }],
  ...overrides,
});

const catalogue = (entries: readonly HelpEntry[]): HelpCatalogue => ({
  entries,
  pages: cataloguePages(entries),
  categoryNames: [...new Set(entries.map((item) => item.category))],
  enabledModules: entries.filter((item) => item.enabled).length,
  totalModules: entries.length,
  prefix: ",",
});

describe("cataloguePages", () => {
  it("keeps 3 modules per page and starts with Core", () => {
    const entries = [
      entry("core", "Core"),
      ...Array.from({ length: 12 }, (_, index) =>
        entry(`module-${index}`, "Utility"),
      ),
    ];
    const pages = cataloguePages(entries);

    expect(pages[0]?.category).toBe("Core");
    expect(pages[0]?.items).toHaveLength(1);
    expect(pages[1]?.category).toBe("Utility");
    expect(pages.map((page) => page.items.length)).toEqual([1, 3, 3, 3, 3]);
  });

  it("sorts modules by display name inside a category", () => {
    const pages = cataloguePages([
      entry("b", "Utility", { displayName: "Beta" }),
      entry("a", "Utility", { displayName: "Alpha" }),
    ]);
    expect(pages[0]?.items.map((item) => item.name)).toEqual(["a", "b"]);
  });
});

describe("helpModuleLines", () => {
  it("uses the module emoji and the command count when enabled", () => {
    const [first] = helpModuleLines(entry("mod", "Moderation"));
    expect(first).toBe("• **MOD** · 1 command");
  });

  it("marks a disabled module with the paused glyph", () => {
    const [first] = helpModuleLines(
      entry("mod", "Moderation", { enabled: false, commands: [] }),
    );
    expect(first).toBe("○ **MOD**");
  });
});

describe("renderCatalogue", () => {
  const entries = [
    entry("core", "Core"),
    entry("mod", "Community", { commands: [] }),
    entry("tickets", "Community", { enabled: false, commands: [] }),
    entry("stats", "Community"),
  ];

  it("renders a summary card and a category card", () => {
    const card = renderCatalogue(catalogue(entries), 0);
    expect(card.components).toHaveLength(2);

    const text = textOf(card);
    expect(text).toContain("**Modules** — 3 enabled of 4");
    expect(text).toContain("**Categories** — 2");
    expect(text).toContain("**Prefix** — `,`");
    expect(text).toContain("Core commands");
  });

  it("offers one Open button per module with its catalogue page", () => {
    const ids = customIds(renderCatalogue(catalogue(entries), 1));
    expect(ids).toContain("help:open:mod:1");
    expect(ids).toContain("help:open:tickets:1");
    expect(ids).toContain("help:goto");
    expect(ids).toContain("help:page:prev:0");
  });

  it("keeps a disabled module in the catalogue with the paused glyph", () => {
    const text = textOf(renderCatalogue(catalogue(entries), 1));
    expect(text).toContain("○ **TICKETS**");
    expect(text).toContain("• **MOD**");
  });

  it("renders an empty state when nothing is available", () => {
    const card = renderCatalogue(catalogue([]), 0);
    expect(textOf(card)).toContain("No commands are available to you here.");
    expect(textOf(card)).toContain("**Try:**");
  });

  it("stays within Discord's 40-component limit on every page", () => {
    const entries = [
      entry("core", "Core"),
      ...Array.from({ length: 40 }, (_, index) =>
        entry(`module-${index}`, "Utility", {
          displayName: `Module ${index}`,
          purpose:
            "A deliberately long purpose line so the card carries full rows.",
          commands: [],
        }),
      ),
      entry("tickets", "Community", { enabled: false, commands: [] }),
    ];
    const full: HelpCatalogue = {
      ...catalogue(entries),
      thumbnailUrl: "https://cdn.example/icon.png",
    };

    for (let page = 0; page < full.pages.length; page += 1) {
      const card = renderCatalogue(full, page);
      expect(componentCount(card)).toBeLessThanOrEqual(40);
      expect(JSON.stringify(card)).not.toContain("Message truncated.");
    }
  });

  it("keeps the category and page controls on a full page", () => {
    const entries = [
      entry("core", "Core"),
      ...Array.from({ length: 9 }, (_, index) =>
        entry(`module-${index}`, "Utility"),
      ),
    ];
    const ids = customIds(renderCatalogue(catalogue(entries), 1));

    expect(ids).toContain("help:goto");
    expect(ids).toContain("help:page:prev:0");
    expect(ids).toContain("help:page:next:2");
    expect(ids).toContain("help:open:module-2:1");
  });
});

describe("renderModuleHelp", () => {
  it("lists commands and paginates past five", () => {
    const commands = Array.from({ length: 6 }, (_, index) => ({
      name: `cmd-${index}`,
      description: `Command ${index}`,
    }));
    const card = renderModuleHelp(entry("mod", "Moderation", { commands }), 2, 0);
    const text = textOf(card);

    expect(text).toContain("**/cmd-0** — Command 0");
    expect(text).toContain("**/cmd-4** — Command 4");
    expect(text).not.toContain("/cmd-5");
    expect(text).toContain("Page 1 of 2 · 6 commands");
    expect(customIds(card)).toContain("help:page:2");
    expect(customIds(card)).toContain(
      "help:commands:mod:2:prev:0",
    );
  });

  it("explains a disabled module and links back", () => {
    const card = renderModuleHelp(
      entry("tickets", "Community", { enabled: false, commands: [] }),
      1,
      0,
    );
    const text = textOf(card);
    expect(text).toContain("turned off on this server");
    expect(text).toContain("/lumi");
    expect(customIds(card)).toContain("help:page:1");
  });

  it("says why a module has no visible commands", () => {
    const card = renderModuleHelp(entry("mod", "Community", { commands: [] }), 0, 0);
    const text = textOf(card);
    expect(text).toContain("No commands in this module are available to you.");
    expect(text).toContain("**Try:**");
  });
});

describe("commandPages", () => {
  it("splits commands five per page", () => {
    const commands = Array.from({ length: 11 }, (_, index) => ({
      name: `c${index}`,
      description: "",
    }));
    expect(commandPages(commands).map((page) => page.length)).toEqual([5, 5, 1]);
  });
});
