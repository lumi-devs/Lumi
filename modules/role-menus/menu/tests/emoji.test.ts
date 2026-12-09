import { describe, expect, it } from "vitest";
import {
  emojiKeyFromReaction,
  isCustomEmojiKey,
  parseEmojiString,
} from "../emoji.js";

describe("reaction emoji keys", () => {
  it("keys custom emoji by ID", () => {
    expect(parseEmojiString("<:lumi:123456789012345678>")).toBe(
      "id:123456789012345678",
    );
    expect(parseEmojiString("<a:party:234567890123456789>")).toBe(
      "id:234567890123456789",
    );
    expect(isCustomEmojiKey("id:234567890123456789")).toBe(true);
  });

  it("keys unicode emoji by their rendered value", () => {
    expect(parseEmojiString("🎉")).toBe("unicode:🎉");
    expect(parseEmojiString(" 🇺🇸 ")).toBe("unicode:🇺🇸");
  });

  it("rejects empty, spaced, and overlong values", () => {
    expect(parseEmojiString("")).toBeNull();
    expect(parseEmojiString("  ")).toBeNull();
    expect(parseEmojiString("not an emoji")).toBeNull();
    expect(parseEmojiString("x".repeat(65))).toBeNull();
  });

  it("normalizes reaction emoji objects", () => {
    expect(
      emojiKeyFromReaction({ id: "345678901234567890", name: "lumi" }),
    ).toBe("id:345678901234567890");
    expect(emojiKeyFromReaction({ id: null, name: "🎉" })).toBe("unicode:🎉");
    expect(emojiKeyFromReaction({ id: null, name: null })).toBeNull();
  });
});
