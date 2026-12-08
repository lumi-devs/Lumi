import type { CardReply } from "@lumi/ui";
import { describe, expect, it } from "vitest";
import {
  renderAboutPitch,
  renderAboutVersions,
} from "../../src/core/about.ts";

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

describe("about pitch card", () => {
  it("pitches the bot, lists three capabilities, and offers two links", () => {
    const card = renderAboutPitch({
      name: "Lumi",
      avatarUrl: "https://cdn.example.test/avatar.png",
      inviteUrl: "https://discord.com/oauth2/authorize?client_id=1",
      moduleCount: 24,
    });

    const text = textOf(card);
    expect(text).toContain("## Lumi");
    expect(text).toContain("**Moderation** —");
    expect(text).toContain("**Modules** — 24 features");
    expect(text).toContain("**Permits** —");

    const links = buttons(card);
    expect(links.map((button) => button.label)).toEqual(["Invite", "Docs"]);
    expect(links.every((button) => typeof button.url === "string")).toBe(true);
  });

  it("keeps version numbers off the pitch card", () => {
    const text = textOf(
      renderAboutPitch({
        name: "Lumi",
        inviteUrl: "https://discord.com/oauth2/authorize",
        moduleCount: 3,
      }),
    );
    expect(text).not.toMatch(/v\d+\.\d+\.\d+/);
    expect(text).not.toContain("PostgreSQL");
    expect(text).not.toContain("Bun");
  });
});

describe("about versions card", () => {
  const input = {
    version: "2.0.0",
    servers: 12,
    members: 1204,
    channels: 88,
    clusters: 2,
    shards: 3,
    botUptime: 60_000,
    hostUptime: 120_000,
    gatewayMs: 42,
    memoryRss: 210 * 1024 * 1024,
    memoryHeap: 120 * 1024 * 1024,
    cpuPercent: 3.4,
    runtime: "Bun v1.4.4",
    postgres: "18.7",
    redis: "8.10.3",
  };

  it("groups instance, runtime, and health values", () => {
    const text = textOf(renderAboutVersions(input));
    expect(text).toContain("**Servers** — 12 · 2 clusters, 3 shards");
    expect(text).toContain("**Members** — 1,204");
    expect(text).toContain("**Lumi** — v2.0.0");
    expect(text).toContain("**Engine** — Bun v1.4.4");
    expect(text).toContain("**PostgreSQL** — 18.7");
    expect(text).toContain("**Redis** — 8.10.3");
    expect(text).toContain("**Gateway** — 42 ms");
    expect(text).toContain("**CPU** — 3.4%");
  });

  it("omits the cluster suffix when running a single process", () => {
    const text = textOf(
      renderAboutVersions({ ...input, clusters: undefined, shards: undefined }),
    );
    expect(text).toContain("**Servers** — 12\n");
  });
});
