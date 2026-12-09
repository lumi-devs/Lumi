import { describe, expect, it } from "vitest";
import type { SnipeEntry } from "../store.js";
import {
  buildSnipeView,
  renderEmptySnipeCard,
  renderSnipeCard,
} from "../view.js";

function entry(overrides: Partial<SnipeEntry> = {}): SnipeEntry {
  return {
    messageId: "message-1",
    guildId: "guild-1",
    channelId: "channel-1",
    kind: "delete",
    author: { id: "user-1", bot: false },
    content: "hello world",
    afterContent: null,
    attachments: [],
    createdAt: 1_700_000_000_000,
    recordedAt: 1_700_000_060_000,
    ...overrides,
  };
}

function cardText(card: { components: readonly { toJSON(): unknown }[] }): string {
  return JSON.stringify(card.components.map((component) => component.toJSON()));
}

describe("snipe view", () => {
  it("renders author, timestamps, and clipped content", () => {
    const view = buildSnipeView(entry(), { index: 1, total: 2 });
    const text = JSON.stringify(view.sections);

    expect(view.title).toBe("Deleted message");
    expect(view.accent).toBe("danger");
    expect(text).toContain("<@user-1>");
    expect(text).toContain("<t:1700000000:f>");
    expect(text).toContain("hello world");
    expect(view.footer).toContain("1 of 2");
  });

  it("notes bot authors and messages without content", () => {
    const text = JSON.stringify(
      buildSnipeView(
        entry({ author: { id: "bot-1", bot: true }, content: "" }),
        { index: 1, total: 1 },
      ).sections,
    );

    expect(text).toContain("This message was sent by a bot.");
    expect(text).toContain("*No text content*");
  });

  it("uses the first image attachment as the thumbnail", () => {
    const view = buildSnipeView(
      entry({
        attachments: [
          {
            name: "report.pdf",
            url: "https://cdn.example/report.pdf",
            contentType: "application/pdf",
          },
          {
            name: "screenshot.png",
            url: "https://cdn.example/screenshot.png",
            contentType: "image/png",
          },
        ],
      }),
      { index: 1, total: 1 },
    );

    expect(view.thumbnailUrl).toBe("https://cdn.example/screenshot.png");
    const text = JSON.stringify(view.sections);
    expect(text).toContain("https://cdn.example/report.pdf");
    expect(text).toContain("https://cdn.example/screenshot.png");
  });

  it("does not use a non-image attachment as the thumbnail", () => {
    const view = buildSnipeView(
      entry({
        attachments: [
          {
            name: "report.pdf",
            url: "https://cdn.example/report.pdf",
            contentType: "application/pdf",
          },
        ],
      }),
      { index: 1, total: 1 },
    );

    expect(view.thumbnailUrl).toBeUndefined();
  });

  it("renders edited messages with before and after content", () => {
    const view = buildSnipeView(
      entry({ kind: "edit", content: "old text", afterContent: "new text" }),
      { index: 1, total: 1 },
    );
    const text = JSON.stringify(view.sections);

    expect(view.title).toBe("Edited message");
    expect(view.accent).toBe("warning");
    expect(text).toContain("Before");
    expect(text).toContain("After");
    expect(text).toContain("old text");
    expect(text).toContain("new text");
  });

  it("renders an empty result card", () => {
    const card = renderEmptySnipeCard("delete");
    expect(cardText(card)).toContain("No deleted messages");
  });

  it("keeps the requested index and total in the footer", () => {
    const card = renderSnipeCard(entry(), { index: 3, total: 1 });
    expect(cardText(card)).toContain("3 of 1");
  });
});
