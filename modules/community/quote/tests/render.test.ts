import type { Message } from "discord.js";
import { describe, expect, it, vi } from "vitest";

vi.mock("@lumi/module-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumi/module-kit")>();
  return {
    ...actual,
    safeFetchImage: vi.fn(async () => {
      throw new Error("no remote images in tests");
    }),
  };
});

vi.mock("../render/fonts.js", () => ({
  ensureQuoteFonts: vi.fn(async () => undefined),
}));

import { segmentQuoteText, useEmojiFallbacks } from "../render/segments.js";
import type { QuoteInput } from "../render.js";
import { defaultQuoteRenderer, stripMarkdown } from "../render.js";

const options = {
  color: false,
  watermark: "Make it a Quote",
  nameSource: "nickname" as const,
  avatarSource: "guild" as const,
  stripMarkdown: false,
  resolveMentions: true,
};

type TextInput = Extract<QuoteInput, { kind: "text" }>;

const textInput = (overrides: Partial<TextInput> = {}): QuoteInput => ({
  kind: "text",
  text: "hello world",
  username: "lumi",
  displayName: "Lumi",
  avatarUrl: "",
  options,
  ...overrides,
});

const messageInput = (): QuoteInput => ({
  kind: "message",
  message: {
    content: "quoted text",
    author: {
      id: "1",
      username: "author",
      globalName: "Author",
      displayAvatarURL: () => "https://example.invalid/author.png",
    },
    member: {
      displayName: "Author Nick",
      displayAvatarURL: () => "https://example.invalid/member.png",
    },
    attachments: new Map(),
    embeds: [],
    guild: null,
  } as unknown as Message,
  options,
});

const pngInfo = (buffer: Buffer) => ({
  signature: buffer.subarray(0, 8).toString("hex"),
  width: buffer.readUInt32BE(16),
  height: buffer.readUInt32BE(20),
});

describe("defaultQuoteRenderer", () => {
  it("renders a text quote at the card size", async () => {
    const info = pngInfo(await defaultQuoteRenderer.render(textInput()));

    expect(info.signature).toBe("89504e470d0a1a0a");
    expect(info.width).toBe(1200);
    expect(info.height).toBe(630);
  });

  it("renders a message quote without an avatar", async () => {
    const info = pngInfo(await defaultQuoteRenderer.render(messageInput()));

    expect(info.width).toBe(1200);
    expect(info.height).toBe(630);
  });

  it("renders without a watermark", async () => {
    const info = pngInfo(
      await defaultQuoteRenderer.render(
        textInput({ options: { ...options, watermark: "  " } }),
      ),
    );

    expect(info.height).toBe(630);
  });

  it("renders long text without overflowing the card", async () => {
    const info = pngInfo(
      await defaultQuoteRenderer.render(
        textInput({ text: "This is a long quote. ".repeat(60) }),
      ),
    );

    expect(info.width).toBe(1200);
    expect(info.height).toBe(630);
  });
});

describe("quote text preparation", () => {
  it("strips Discord markdown when enabled", () => {
    expect(stripMarkdown("**bold** _it_ ~~gone~~ `code`")).toBe(
      "bold it gone code",
    );
  });

  it("keeps custom emoji as renderable segments", () => {
    expect(segmentQuoteText("hi <:wave:123456789012345678>")).toEqual([
      { kind: "text", value: "hi " },
      {
        kind: "emoji",
        url: "https://cdn.discordapp.com/emojis/123456789012345678.png?size=64",
        fallback: "<:wave:123456789012345678>",
      },
    ]);
  });

  it("finds unicode emoji", () => {
    expect(segmentQuoteText("hi 😀")).toEqual([
      { kind: "text", value: "hi " },
      {
        kind: "emoji",
        url: "https://cdn.jsdelivr.net/gh/jdecked/twemoji@latest/assets/72x72/1f600.png",
        fallback: "😀",
      },
    ]);
  });

  it("draws a missing custom emoji as its literal source", () => {
    const segments = segmentQuoteText("hi <:wave:123456789012345678>");
    expect(useEmojiFallbacks(segments, new Map())).toEqual([
      { kind: "text", value: "hi <:wave:123456789012345678>" },
    ]);
  });
});
