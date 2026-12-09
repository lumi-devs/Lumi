import { CardAccents, type CardReply } from "@lumi/ui";
import { describe, expect, it } from "vitest";
import {
  healthGlyph,
  healthValue,
  renderAddonPanel,
} from "../../src/admin/panel/addonViews.ts";
import type { BotServices } from "../../src/core/contracts.ts";

interface JsonComponent {
  type: number;
  content?: string;
  label?: string;
  style?: number;
  disabled?: boolean;
  custom_id?: string;
  components?: JsonComponent[];
  accessory?: JsonComponent;
}

const container = (card: CardReply) =>
  card.components[0]!.toJSON() as unknown as {
    accent_color?: number;
    components: JsonComponent[];
  };

const walk = (card: CardReply): JsonComponent[] => {
  const out: JsonComponent[] = [];
  const visit = (list: readonly JsonComponent[]): void => {
    for (const component of list) {
      out.push(component);
      if (component.accessory) out.push(component.accessory);
      if (component.components) visit(component.components);
    }
  };
  visit(container(card).components);
  return out;
};

const textOf = (card: CardReply): string =>
  walk(card)
    .filter((component) => component.type === 10)
    .map((component) => component.content ?? "")
    .join("\n");

const buttons = (card: CardReply) =>
  walk(card).filter((component) => component.type === 2);

const installed = [
  {
    name: "status",
    version: "1.2.0",
    commit: "abcdef1234567890",
    pinned: false,
    installedAt: new Date("2026-12-01T00:00:00Z"),
    repoName: "lumi-addons",
  },
];

const services = () =>
  ({
    addons: {
      listInstalled: async () => installed,
      listFindings: async () => [
        {
          name: "status",
          blocked: 0,
          advisory: 2,
          reasons: ["package.json lists a script"],
        },
      ],
      listRepos: async () => [],
      getAutoUpdate: async () => ({
        enabled: false,
        intervalMinutes: 360,
        lastCheckedAt: null,
      }),
    },
  }) as unknown as BotServices;

const repo = {
  id: 1,
  name: "lumi-addons",
  url: "https://github.com/lumi-devs/lumi-addons",
  branch: "v2/addons",
  commit: "abcdef1234567890",
  installed: 0,
};

const repoModules = () =>
  ({
    addons: {
      listInstalled: async () => installed,
      listFindings: async () => [],
      listRepos: async () => [{ ...repo, installed: 2 }],
      listRepoModules: async () => [
        {
          name: "confessions",
          displayName: "Confessions",
          emoji: "🤫",
          description: "Anonymous confessions with threaded replies.",
          version: "2.1.0",
          installed: true,
        },
        {
          name: "promoter",
          displayName: "Promoter",
          emoji: "📣",
          description: "Scheduled promotion posts.",
          version: "2.0.0",
          installed: true,
        },
        {
          name: "activity-roles",
          displayName: "Activity Roles",
          emoji: "🏅",
          description: "Roles for sustained activity.",
          version: "2.0.0",
          installed: false,
        },
      ],
      getAutoUpdate: async () => ({
        enabled: false,
        intervalMinutes: 360,
        lastCheckedAt: null,
      }),
    },
  }) as unknown as BotServices;

const separatorRuns = (card: CardReply): number[] =>
  container(card)
    .components.map((component) => component.type)
    .flatMap((type, index, types) =>
      type === 14 && types[index - 1] === 14 ? [index] : [],
    );

const interaction = () => ({
  customId: "lumi:addon:home",
  guildId: "1",
  guild: null,
  user: { id: "1" },
});

describe("add-on health", () => {
  it("maps findings to the shared status glyphs", () => {
    expect(healthGlyph({ name: "a", blocked: 1, advisory: 0, reasons: [] })).toBe(
      "✕",
    );
    expect(healthGlyph({ name: "a", blocked: 0, advisory: 2, reasons: [] })).toBe(
      "!",
    );
    expect(healthGlyph({ name: "a", blocked: 0, advisory: 0, reasons: [] })).toBe(
      "●",
    );
    expect(healthGlyph(undefined)).toBe("●");
  });

  it("states counts instead of a bare flag", () => {
    expect(
      healthValue({ name: "a", blocked: 1, advisory: 0, reasons: [] }),
    ).toContain("1 blocked finding");
    expect(
      healthValue({ name: "a", blocked: 0, advisory: 2, reasons: [] }),
    ).toBe("2 advisory findings · loads");
    expect(healthValue({ name: "a", blocked: 0, advisory: 0, reasons: [] })).toBe(
      "No findings",
    );
  });
});

describe("add-on cards", () => {
  it("summarises the add-on list", async () => {
    process.env.OWNER_IDS = "1";
    const card = await renderAddonPanel(
      interaction() as never,
      services(),
      { kind: "home" },
    );
    const text = textOf(card);

    expect(text).toContain("**0** repositories");
    expect(text).toContain("**1** installed");
    expect(text).toContain("! **status** `1.2.0`");
    expect(buttons(card).map((button) => button.label)).toContain("Open");
  });

  it("asks before uninstalling, with the action as the first button", async () => {
    process.env.OWNER_IDS = "1";
    const card = await renderAddonPanel(
      interaction() as never,
      services(),
      { kind: "uninstall", name: "status" },
    );

    expect(container(card).accent_color).toBe(CardAccents.danger);
    expect(textOf(card)).toContain("stops running");
    const labels = buttons(card).map((button) => button.label);
    expect(labels).toEqual(["Uninstall", "Cancel"]);
    expect(buttons(card)[0]?.custom_id).toBe("lumi:addon:uninstalldo:status");
  });

  it("asks before removing a repository, with the consequence spelled out", async () => {
    process.env.OWNER_IDS = "1";
    const card = await renderAddonPanel(
      interaction() as never,
      services(),
      { kind: "remove", name: "lumi-addons" },
    );

    expect(container(card).accent_color).toBe(CardAccents.danger);
    expect(textOf(card)).toContain("deletes its cached copy");
    expect(buttons(card).map((button) => button.label)).toEqual([
      "Remove",
      "Cancel",
    ]);
  });

  it("keeps one separator between the header and the controls", async () => {
    process.env.OWNER_IDS = "1";
    const card = await renderAddonPanel(
      interaction() as never,
      repoModules(),
      { kind: "repos" },
    );

    expect(separatorRuns(card)).toEqual([]);
  });

  it("gives every installed row its own button id", async () => {
    process.env.OWNER_IDS = "1";
    const card = await renderAddonPanel(
      interaction() as never,
      repoModules(),
      { kind: "browse", name: "lumi-addons", page: 0 },
    );
    const ids = buttons(card)
      .map((button) => button.custom_id)
      .filter((id): id is string => id !== undefined);

    expect(new Set(ids).size).toBe(ids.length);
    expect(
      buttons(card)
        .filter((button) => button.label === "Installed")
        .every((button) => button.disabled === true),
    ).toBe(true);
  });
});
