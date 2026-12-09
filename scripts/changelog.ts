import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

export interface CommitEntry {
  readonly sha: string;
  readonly subject: string;
}

export interface ChangelogInput {
  readonly tag: string;
  readonly previousTag: string | null;
  readonly repository: string;
  readonly commits: readonly CommitEntry[];
}

export interface ChangelogEntry {
  readonly sha: string;
  readonly text: string;
}

export interface ChangelogSection {
  readonly title: string;
  readonly entries: readonly ChangelogEntry[];
}

const SectionTitles = [
  "Breaking changes",
  "Features",
  "Fixes",
  "Performance",
  "Refactoring",
  "Documentation",
  "Tests",
  "Build",
  "CI",
  "Maintenance",
] as const;

type SectionTitle = (typeof SectionTitles)[number];

const TypeSections: Readonly<Record<string, SectionTitle>> = {
  feat: "Features",
  fix: "Fixes",
  perf: "Performance",
  refactor: "Refactoring",
  docs: "Documentation",
  doc: "Documentation",
  test: "Tests",
  tests: "Tests",
  build: "Build",
  ci: "CI",
};

const Conventional = /^([a-z]+)(?:\(([^()]+)\))?(!)?:\s+(.+)$/u;
const MergeSubject =
  /^Merge (?:branch|pull request|remote-tracking branch|commit)\b/u;
const ReleaseSubject =
  /^(?:chore\(release\)|chore: release|release:|v\d+\.\d+\.\d+)/u;

function classify(
  commit: CommitEntry,
): { section: SectionTitle; text: string } | null {
  const subject = commit.subject.trim();
  if (!subject || MergeSubject.test(subject) || ReleaseSubject.test(subject)) {
    return null;
  }

  const match = Conventional.exec(subject);
  if (!match) return { section: "Maintenance", text: subject };

  const [, type, scope, breaking, summary] = match;
  if (!type || !summary) return { section: "Maintenance", text: subject };

  const section = breaking ? "Breaking changes" : TypeSections[type];
  return {
    section: section ?? "Maintenance",
    text: scope ? `**${scope}**: ${summary}` : summary,
  };
}

export function buildSections(
  commits: readonly CommitEntry[],
): ChangelogSection[] {
  const grouped = new Map<SectionTitle, ChangelogEntry[]>();

  for (const commit of commits) {
    const classified = classify(commit);
    if (!classified) continue;
    const bucket = grouped.get(classified.section) ?? [];
    bucket.push({ sha: commit.sha, text: classified.text });
    grouped.set(classified.section, bucket);
  }

  return SectionTitles.filter((title) => grouped.has(title)).map((title) => ({
    title,
    entries: grouped.get(title) ?? [],
  }));
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function renderChangelog(input: ChangelogInput): string {
  const lines: string[] = [`## What changed in ${input.tag}`, ""];

  if (input.previousTag) {
    const tagUrl = `https://github.com/${input.repository}/releases/tag/${input.previousTag}`;
    lines.push(`Changes since [\`${input.previousTag}\`](${tagUrl}).`, "");
  } else {
    lines.push("First tagged release.", "");
  }

  const sections = buildSections(input.commits);
  if (sections.length === 0) {
    lines.push("No user-facing changes.", "");
  }

  for (const section of sections) {
    lines.push(`### ${section.title}`, "");
    for (const entry of section.entries) {
      const commitUrl = `https://github.com/${input.repository}/commit/${entry.sha}`;
      lines.push(
        `- ${entry.text} ([\`${shortSha(entry.sha)}\`](${commitUrl}))`,
      );
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function git(args: readonly string[]): string {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function previousTag(tag: string): string | null {
  try {
    const found = git([
      "describe",
      "--tags",
      "--abbrev=0",
      "--match",
      "v*",
      `${tag}^`,
    ]);
    return found || null;
  } catch {
    return null;
  }
}

function readCommits(tag: string, previous: string | null): CommitEntry[] {
  const range = previous ? `${previous}..${tag}` : tag;
  const raw = git(["log", "--format=%H%x09%s", range]);
  if (!raw) return [];

  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const [sha = "", ...rest] = line.split("\t");
      return { sha, subject: rest.join("\t") };
    });
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

async function main(): Promise<void> {
  const tag = option("--tag") ?? process.env.GITHUB_REF_NAME;
  const repository = option("--repository") ?? process.env.GITHUB_REPOSITORY;

  if (!tag || !repository) {
    console.error(
      "Usage: bun scripts/changelog.ts --tag <tag> --repository <owner/repo> [--output <file>]",
    );
    process.exit(1);
  }

  const previous = previousTag(tag);
  const markdown = renderChangelog({
    tag,
    previousTag: previous,
    repository,
    commits: readCommits(tag, previous),
  });

  const output = option("--output");
  if (output) {
    const target = path.resolve(output);
    writeFileSync(target, markdown);
    console.error(`Wrote ${target}`);
    return;
  }

  process.stdout.write(markdown);
}

if (import.meta.main) {
  await main();
}
