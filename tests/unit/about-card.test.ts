import type { CardReply } from "@lumi/ui";
import { describe, expect, it } from "vitest";
import { renderAboutCard } from "../../src/core/about.ts";

interface JsonComponent {
  type: number;
  content?: string;
  label?: string;
  url?: string;
  components?: JsonComponent[];
}

const components = (card: CardReply): JsonComponent[] => {
  const out: JsonComponent[] = [];
  const visit = (list: readonly JsonComponent[]): void => {
    for (const component of list) {
      out.push(component);
      if (component.components) visit(component.components);
    }
  };
  for (const container of card.components) {
    visit(
      (container.toJSON() as unknown as { components: JsonComponent[] })
        .components,
    );
  }
  return out;
};

const textOf = (card: CardReply): string =>
  components(card)
    .filter((component) => component.type === 10)
    .map((component) => component.content ?? "")
    .join("\n");

const buttons = (card: CardReply) =>
  components(card).filter((component) => component.type === 2);

const aboutCard = () =>
  renderAboutCard({
    title: "Lumi",
    subtitle: "v2.0.0 · Modular Platform",
    footer: "Lumi V2 - PostgreSQL + Redis + Components V2",
    thumbnailUrl: "https://cdn.example.test/avatar.png",
    inviteUrl: "https://discord.com/oauth2/authorize?client_id=1",
    body: [
      "🟢 `ONLINE` · Self-hosted modular Discord bot.",
      "**Instance**\n• **Servers:** `12` · **Members:** `1.2K`",
      "**Performance**\n• **Gateway:** `42 ms`",
      "**Stack**\n• `Bun v1.4.4` · `PostgreSQL 18.7`",
    ],
  });

describe("about card", () => {
  it("keeps the old header, instance, performance, stack, and links", () => {
    const card = aboutCard();
    const text = textOf(card);

    expect(text).toContain("## Lumi");
    expect(text).toContain("v2.0.0 · Modular Platform");
    expect(text).toContain("🟢 `ONLINE`");
    expect(text).toContain("**Instance**");
    expect(text).toContain("**Performance**");
    expect(text).toContain("**Stack**");
    expect(text).toContain("PostgreSQL 18.7");
  });

  it("does not add a side accent", () => {
    const container = aboutCard().components[0]!.toJSON() as unknown as {
      accent_color?: number;
    };
    expect(container.accent_color).toBeUndefined();
  });

  it("offers the four old links", () => {
    const links = buttons(aboutCard());
    expect(links.map((button) => button.label)).toEqual([
      "Source Code",
      "Docs",
      "Invite",
      "Setup Guide",
    ]);
    expect(links.every((button) => typeof button.url === "string")).toBe(true);
  });
});
