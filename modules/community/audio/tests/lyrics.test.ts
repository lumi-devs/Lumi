import { describe, expect, it } from "vitest";
import { parseSyncedLyrics, renderSyncedLyricsWindow } from "../lyrics.js";

describe("synced lyrics", () => {
  const sampleLrc = [
    "[00:05.00] Line one",
    "[00:10.50] Line two",
    "[00:15.00] Line three",
    "[00:20.00] Line four",
  ].join("\n");

  it("parses LRC timestamps into sorted entries", () => {
    const parsed = parseSyncedLyrics(sampleLrc);
    expect(parsed).toEqual([
      { timeMs: 5000, text: "Line one" },
      { timeMs: 10500, text: "Line two" },
      { timeMs: 15000, text: "Line three" },
      { timeMs: 20000, text: "Line four" },
    ]);
  });

  it("highlights the active line for the current playback position", () => {
    const parsed = parseSyncedLyrics(sampleLrc);
    const rendered = renderSyncedLyricsWindow(parsed, 12000, 4);
    expect(rendered).toContain("▶ **Line two**");
    expect(rendered).not.toContain("▶ **Line three**");
  });
});
