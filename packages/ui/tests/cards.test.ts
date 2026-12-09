import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  SectionBuilder,
  TextDisplayBuilder,
} from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CardAccents,
  type CardReply,
  confirmCard,
  detailCard,
  ephemeralCard,
  fitLines,
  makeCard,
  makeEmptyCard,
  makeErrorCard,
  makeInfoCard,
  makeListCard,
  makeSuccessCard,
  makeWarningCard,
  mediaCard,
  paginatedCard,
  row,
  settingsCard,
} from "../src/index.ts";

interface AnyComponent {
  type: number;
  content?: string;
  label?: string;
  style?: number;
  custom_id?: string;
  accessory?: { custom_id?: string; components?: AnyComponent[] };
  components?: AnyComponent[];
}

const countAll = (components: AnyComponent[]): number =>
  components.reduce(
    (total, component) =>
      total +
      1 +
      countAll(component.components ?? []) +
      (component.accessory
        ? 1 + countAll(component.accessory.components ?? [])
        : 0),
    0,
  );

const containerJson = (card: CardReply): { components: AnyComponent[] } =>
  card.components[0]!.toJSON() as unknown as { components: AnyComponent[] };

const componentTexts = (card: CardReply): string[] => {
  const texts: string[] = [];
  const walk = (components: AnyComponent[]): void => {
    for (const component of components) {
      if (component.type === 10 && component.content) texts.push(component.content);
      if (component.components) walk(component.components);
    }
  };
  walk(containerJson(card).components);
  return texts;
};

const textOf = (card: CardReply): string => componentTexts(card).join("\n");
const bodyText = (card: CardReply): string => componentTexts(card).at(-1) ?? "";
const accentOf = (card: CardReply): number | undefined =>
  (card.components[0]!.toJSON() as { accent_color?: number }).accent_color;
const separatorCount = (card: CardReply): number =>
  containerJson(card).components.filter((component) => component.type === 14)
    .length;
const rowButtons = (card: CardReply): AnyComponent[] =>
  containerJson(card)
    .components.filter((component) => component.type === 1)
    .flatMap((component) => component.components ?? []);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("card envelope", () => {
  it("builds a Components V2 reply with no embeds", () => {
    const card = makeInfoCard("Title", "body");
    expect(card.flags).toBe(MessageFlags.IsComponentsV2);
    expect(card).not.toHaveProperty("embeds");
    expect(card.components).toHaveLength(1);
    expect(card.allowedMentions).toEqual({ parse: [] });
  });

  it("adds the ephemeral flag without dropping V2", () => {
    const card = ephemeralCard(makeErrorCard("Error", "Failed"));
    expect(card.flags).toBe(
      MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    );
  });

  it("uses one semantic accent per preset", () => {
    expect(accentOf(makeInfoCard("T", "b"))).toBeUndefined();
    expect(accentOf(makeSuccessCard("T", "b"))).toBe(CardAccents.success);
    expect(accentOf(makeWarningCard("T", "b"))).toBe(CardAccents.warning);
    expect(accentOf(makeErrorCard("T", "b"))).toBe(CardAccents.danger);
    expect(accentOf(makeEmptyCard("T", "Why"))).toBeUndefined();
  });

  it("leaves the accent unset when no meaning applies", () => {
    expect(accentOf(makeCard(undefined, "T", "b"))).toBeUndefined();
  });
});

describe("text limits", () => {
  it("keeps a body of exactly 4000 characters", () => {
    const body = "a".repeat(4000);
    expect(bodyText(makeInfoCard("T", body))).toBe(body);
  });

  it("clips a 4001 character body with an ellipsis and a truncation notice", () => {
    const text = bodyText(makeInfoCard("T", "a".repeat(4001)));
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text.endsWith("…\n-# Message truncated.")).toBe(true);
  });

  it("clips every body part, not just the last one", () => {
    const card = makeInfoCard("T", ["b".repeat(5000), "c".repeat(5000)]);
    for (const text of componentTexts(card)) {
      expect(text.length).toBeLessThanOrEqual(4000);
    }
  });

  it("keeps the notice line and drops overflowing entries in fitLines", () => {
    const lines = Array.from({ length: 50 }, () => "x".repeat(10));
    const fitted = fitLines(lines, 100);
    expect(fitted).toContain("more item(s).");
    expect(fitted.split("\n").length).toBeLessThan(lines.length);
    expect(fitted.length).toBeLessThanOrEqual(100);
  });

  it("caps a list card at 25 rows", () => {
    const card = makeListCard(
      "List",
      Array.from({ length: 40 }, (_, index) => `entry ${index}`),
    );
    const text = textOf(card);
    expect(text).toContain("...and 15 more item(s).");
    expect(
      text.split("\n").filter((line) => line.startsWith("• ")),
    ).toHaveLength(25);
  });
});

describe("component budget", () => {
  const overflow = (): SectionBuilder[] =>
    Array.from({ length: 41 }, (_, index) =>
      new SectionBuilder()
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(`b${index}`)
            .setLabel("Open")
            .setStyle(ButtonStyle.Secondary),
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`row ${index}`),
        ),
    );

  it("truncates oversized cards instead of throwing", () => {
    const card = makeInfoCard("T", "b", { blocks: overflow() });
    const json = containerJson(card);
    expect(containerJson(card).components.length).toBeLessThanOrEqual(40);
    expect(json.components.at(-1)).toMatchObject({
      content: "-# Message truncated.",
    });
  });
});

describe("layout grammar", () => {
  it("keeps the title divider and separates body parts", () => {
    const card = makeInfoCard("Title", ["one", "two"]);
    expect(separatorCount(card)).toBe(2);
  });

  it("separates sections and the title", () => {
    const card = settingsCard("Title", "Context", [
      { rows: ["one"] },
      { label: "Second", rows: ["two"] },
    ]);
    expect(separatorCount(card)).toBe(2);
  });

  it("drops empty body parts instead of rendering a leading divider", () => {
    const card = makeInfoCard("Title", ["", "kept"]);
    expect(separatorCount(card)).toBe(1);
    expect(componentTexts(card)).toContain("kept");
  });

  it("never renders two separators in a row", () => {
    const types = containerJson(
      mediaCard("Banner", [], "https://example.test/banner.png"),
    ).components.map((component) => component.type);
    for (let index = 1; index < types.length; index += 1) {
      expect(types[index] === 14 && types[index - 1] === 14).toBe(false);
    }
  });

  it("clips past three sections", () => {
    const card = settingsCard("Title", undefined, [
      { rows: ["a"] },
      { rows: ["b"] },
      { rows: ["c"] },
      { rows: ["d"] },
    ]);
    expect(textOf(card)).toContain("a");
    expect(textOf(card)).not.toContain("d");
  });

  it("clips past five rows in a section", () => {
    const card = settingsCard("Title", undefined, [
      { rows: ["a", "b", "c", "d", "e", "f"] },
    ]);
    expect(textOf(card)).toContain("more not shown.");
  });

  it("renders labelled rows as bold label, em dash, value", () => {
    const card = settingsCard("Title", "Context", [
      { label: "Status", rows: [{ label: "State", value: "Online" }] },
    ]);
    expect(textOf(card)).toContain("**Status**");
    expect(textOf(card)).toContain("**State** — Online");
  });
});

describe("named builders", () => {
  it("settingsCard carries a title, a muted context line and one action row", () => {
    const card = settingsCard(
      "Module",
      "Configure it here",
      [{ label: "General", rows: [{ label: "Enabled", value: "Yes" }] }],
      [row(new ButtonBuilder().setCustomId("open").setLabel("Open"))],
    );
    expect(textOf(card)).toContain("## Module");
    expect(textOf(card)).toContain("-# Configure it here");
    expect(containerJson(card).components.at(-1)?.type).toBe(1);
    expect(accentOf(card)).toBeUndefined();
  });

  it("paginatedCard renders a page footer and a pager", () => {
    const card = paginatedCard("List", ["one"], {
      page: 1,
      totalPages: 3,
      pageCustomId: "page",
    });
    expect(textOf(card)).toContain("-# Page 2 of 3");
    expect(rowButtons(card).map((button) => button.label)).toEqual([
      "Prev",
      "2 / 3",
      "Next",
    ]);
  });

  it("paginatedCard omits the pager on a single page", () => {
    const card = paginatedCard("List", ["one"], {
      page: 0,
      totalPages: 1,
      pageCustomId: "page",
    });
    expect(rowButtons(card)).toHaveLength(0);
    expect(textOf(card)).toContain("-# Page 1 of 1");
  });

  it("detailCard paginates at five fields per page", () => {
    const fields = Array.from({ length: 7 }, (_, index) => ({
      label: `Field ${index}`,
      value: `Value ${index}`,
    }));
    expect(() => detailCard("Detail", fields)).toThrow(/pageCustomId/);

    const card = detailCard("Detail", fields, { pageCustomId: "detail" });
    expect(textOf(card)).toContain("**Field 4** — Value 4");
    expect(textOf(card)).not.toContain("Field 5");
    expect(rowButtons(card).map((button) => button.label)).toEqual([
      "Prev",
      "1 / 2",
      "Next",
    ]);
  });

  it("confirmCard puts the destructive action second and danger-styles it", () => {
    const card = confirmCard("Delete role", "This cannot be undone.", {
      confirmId: "confirm",
      cancelId: "cancel",
      danger: true,
      confirmLabel: "Delete",
    });
    expect(accentOf(card)).toBe(CardAccents.danger);
    const buttons = rowButtons(card);
    expect(buttons.map((button) => button.label)).toEqual(["Delete", "Cancel"]);
    expect(buttons[0]?.style).toBe(ButtonStyle.Danger);
  });

  it("mediaCard attaches exactly one image", () => {
    const card = mediaCard(
      "Track",
      ["Now playing"],
      "https://example.test/a.png",
    );
    const galleries = containerJson(card).components.filter(
      (component) => component.type === 12,
    );
    expect(galleries).toHaveLength(1);
    expect(accentOf(card)).toBeUndefined();
  });

  it("renders a row action as the section accessory", () => {
    const card = settingsCard("Module", undefined, [
      {
        rows: [
          {
            label: "Prefix",
            value: "!",
            action: { customId: "edit", label: "Edit" },
          },
        ],
      },
    ]);
    const section = containerJson(card).components.find(
      (component) => component.type === 9,
    );
    expect(section?.accessory?.custom_id).toBe("edit");
  });
});

describe("empty state", () => {
  it("renders the reason and the next step without a default footer", () => {
    const card = makeEmptyCard(
      "Tickets",
      "No tickets yet.",
      "Open one with /ticket.",
    );
    const text = textOf(card);
    expect(text).toContain("No tickets yet.");
    expect(text).toContain("**Try:** Open one with /ticket.");
    expect(text).toContain("No items to display");
  });
});

describe("action rows", () => {
  it("clips more than five rows", () => {
    const rows = Array.from({ length: 6 }, () =>
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("b").setLabel("B"),
      ),
    );
    const card = makeInfoCard("T", "b", { actionRows: rows });
    expect(rowButtons(card)).toHaveLength(5);
  });

  it("clips more than five components in a row", () => {
    const buttons = Array.from({ length: 6 }, (_, index) =>
      new ButtonBuilder().setCustomId(`b${index}`).setLabel(`B${index}`),
    );
    const card = makeInfoCard("T", "b", {
      actionRows: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(buttons),
      ],
    });
    expect(rowButtons(card)).toHaveLength(5);
  });
});

describe("component budget", () => {
  it("counts section accessories and trims to Discord's 40-component limit", () => {
    const blocks = Array.from({ length: 14 }, (_, index) => {
      const section = new SectionBuilder().setButtonAccessory(
        new ButtonBuilder().setCustomId(`b${index}`).setLabel("Open"),
      );
      section.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**Row ${index}**`),
      );
      return section;
    });
    const card = makeInfoCard("T", "body", { blocks });
    expect(1 + countAll(containerJson(card).components)).toBeLessThanOrEqual(
      40,
    );
    expect(componentTexts(card)).toContain("-# Message truncated.");
  });
});

describe("section limits in production", () => {
  it("clips rows and sections instead of throwing", () => {
    vi.stubEnv("NODE_ENV", "production");
    const card = settingsCard("Title", undefined, [
      { label: "One", rows: ["a", "b", "c", "d", "e", "f", "g"] },
      { label: "Two", rows: ["h"] },
      { label: "Three", rows: ["i"] },
      { label: "Four", rows: ["j"] },
    ]);
    const text = textOf(card);
    expect(text).toContain("**One**");
    expect(text).toContain("3 more not shown.");
    expect(text).not.toContain("**Four**");
  });
});
