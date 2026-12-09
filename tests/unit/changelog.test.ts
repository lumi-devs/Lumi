import { describe, expect, it } from "vitest";
import {
  buildSections,
  type ChangelogInput,
  renderChangelog,
} from "../../scripts/changelog.ts";

const sha = (value: number): string =>
  `${"a".repeat(6)}${value}`.padEnd(40, "0");

describe("changelog sections", () => {
  it("groups conventional commits in a fixed order", () => {
    const sections = buildSections([
      { sha: sha(1), subject: "fix(audio): resume paused tracks" },
      { sha: sha(2), subject: "feat(automod): add dry-run preview" },
      { sha: sha(3), subject: "perf(db): add guild case index" },
      { sha: sha(4), subject: "docs: document appeals" },
    ]);

    expect(sections.map((section) => section.title)).toEqual([
      "Features",
      "Fixes",
      "Performance",
      "Documentation",
    ]);
    expect(sections[0]?.entries[0]?.text).toBe(
      "**automod**: add dry-run preview",
    );
  });

  it("lifts breaking commits out of their type section", () => {
    const sections = buildSections([
      { sha: sha(1), subject: "feat(db)!: drop the dj role column" },
      { sha: sha(2), subject: "feat: add restriction roles" },
    ]);

    expect(sections.map((section) => section.title)).toEqual([
      "Breaking changes",
      "Features",
    ]);
    expect(sections[0]?.entries[0]?.text).toBe(
      "**db**: drop the dj role column",
    );
  });

  it("drops merges and release chores", () => {
    const sections = buildSections([
      { sha: sha(1), subject: "Merge pull request #12 from lumi-devs/audio" },
      { sha: sha(2), subject: "chore(release): v2.1.0" },
      { sha: sha(3), subject: "fix: keep occupied voice channels" },
    ]);

    expect(sections).toHaveLength(1);
    expect(sections[0]?.entries).toHaveLength(1);
  });

  it("files unknown commit styles under maintenance", () => {
    const sections = buildSections([
      { sha: sha(1), subject: "Update docs links" },
      { sha: sha(2), subject: "chore(deps): bump undici" },
    ]);

    expect(sections).toEqual([
      {
        title: "Maintenance",
        entries: [
          { sha: sha(1), text: "Update docs links" },
          { sha: sha(2), text: "**deps**: bump undici" },
        ],
      },
    ]);
  });
});

describe("changelog rendering", () => {
  const base: Omit<ChangelogInput, "commits"> = {
    tag: "v2.2.0",
    previousTag: "v2.1.0",
    repository: "lumi-devs/Lumi",
  };

  it("links the previous tag and each commit", () => {
    const markdown = renderChangelog({
      ...base,
      commits: [{ sha: sha(1), subject: "feat: add snipe module" }],
    });

    expect(markdown).toContain("## What changed in v2.2.0");
    expect(markdown).toContain(
      "https://github.com/lumi-devs/Lumi/releases/tag/v2.1.0",
    );
    expect(markdown).toContain(
      `https://github.com/lumi-devs/Lumi/commit/${sha(1)}`,
    );
    expect(markdown).toContain("### Features");
  });

  it("renders an empty state when nothing user-facing changed", () => {
    const markdown = renderChangelog({
      ...base,
      previousTag: null,
      commits: [{ sha: sha(1), subject: "Merge branch 'v2/develop'" }],
    });

    expect(markdown).toContain("First tagged release.");
    expect(markdown).toContain("No user-facing changes.");
  });
});
