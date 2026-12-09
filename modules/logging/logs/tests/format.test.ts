import { describe, expect, it } from "vitest";
import {
  clipText,
  fencedCode,
  inlineCode,
  singleLine,
} from "../../../shared/markdown.js";
import { boundedList, logCard, renderLogCard, userRef } from "../format.js";

const guild = { id: "guild-1", name: "Test Guild" };

describe("log formatting", () => {
  it("wraps content in a fence longer than any backtick run", () => {
    const value = "before ``` inside";
    const rendered = fencedCode(value, 1024);
    expect(rendered).toBe("````\nbefore ``` inside\n````");
  });

  it("truncates content before choosing the fence", () => {
    expect(fencedCode("abcdef", 3)).toBe("```\nabc\n```");
  });

  it("renders empty content as a placeholder", () => {
    expect(fencedCode("", 1024)).toBe("*No content*");
  });

  it("uses an inline span for author names with backticks", () => {
    expect(inlineCode("a`b")).toBe("``a`b``");
    expect(inlineCode("plain")).toBe("`plain`");
  });

  it("truncates plain text with an ellipsis", () => {
    expect(clipText("abcdef", 4)).toBe("abc…");
    expect(clipText("abc", 3)).toBe("abc");
  });

  it("collapses whitespace before trimming", () => {
    expect(singleLine("  a\n\t b  ", 20)).toBe("a b");
  });

  it("renders user mentions with the raw id", () => {
    expect(userRef("123456789012345678")).toBe(
      "<@123456789012345678> (`123456789012345678`)",
    );
  });

  it("bounds lists and reports the remainder", () => {
    expect(boundedList(["a", "b", "c"], 2)).toBe("a, b and 1 more");
    expect(boundedList([], 2)).toBeNull();
  });
});

describe("card models", () => {
  it("drops empty rows and keeps a consistent context/details split", () => {
    const at = new Date("2026-01-01T00:00:00Z");
    const model = logCard({
      accent: "info",
      title: "Member joined",
      guild,
      target: { label: "Member", value: userRef("1") },
      actorId: null,
      reason: null,
      details: [
        null,
        { label: "Members", value: "" },
        { label: "Count", value: "2" },
      ],
      at,
    });

    expect(model.context).toEqual([{ label: "Member", value: "<@1> (`1`)" }]);
    expect(model.details).toEqual([{ label: "Count", value: "2" }]);
    expect(model.footer).toContain("<t:");
    expect(JSON.stringify(model)).not.toContain('""');
  });

  it("renders one section per non-empty group without stacked separators", () => {
    const at = new Date("2026-01-01T00:00:00Z");
    const card = renderLogCard(
      logCard({
        accent: "danger",
        title: "Member banned",
        guild,
        target: { label: "Member", value: userRef("2") },
        actorId: "3",
        reason: "raid",
        details: [null],
        at,
      }),
    );

    const json = card.components[0]?.toJSON() as unknown as {
      components: Array<{ type: number }>;
    };
    const types = json.components.map((component) => component.type);
    expect(
      types.some((type, index) => type === 14 && types[index + 1] === 14),
    ).toBe(false);
  });
});
