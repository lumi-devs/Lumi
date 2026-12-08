import { describe, expect, it, vi } from "vitest";
import { PermitRepository } from "../../packages/permits/src/repository.ts";
import { allExplanationCard } from "../../src/admin/permits/explain.ts";

function cardText(card: any): string {
  const container = JSON.parse(JSON.stringify(card.components[0]));
  return container.components
    .filter((component: any) => component.type === 10)
    .map((component: any) => component.content)
    .join("\n");
}

describe("allExplanationCard", () => {
  it("groups every node by verdict", () => {
    const results = new Map([
      [
        "mod.ban",
        {
          rows: [{ tier: "custom:user", verdict: "allow" as const }],
          allowed: true,
        },
      ],
      [
        "admin.config",
        {
          rows: [{ tier: "custom:user", verdict: "deny" as const }],
          allowed: false,
        },
      ],
      [
        "mod.kick",
        {
          rows: [{ tier: "owner", verdict: "pass" as const }],
          allowed: false,
        },
      ],
    ]);

    const card = allExplanationCard(results, {
      userId: "123",
      actionRows: [],
    });
    const text = cardText(card);

    expect(text).toContain("**Allowed** — 1");
    expect(text).toContain("**Denied** — 1");
    expect(text).toContain("**No explicit permit** — 1");
    expect(text).toContain("**Denied nodes**");
    expect(text).toContain("`admin.config`");
    expect(text).toContain("**Allowed nodes**");
    expect(text).toContain("`mod.ban`");
    expect(text).toContain("1 passed without an explicit permit");
  });
});

describe("PermitRepository.explainPermitNodes", () => {
  it("evaluates every node from a single permit chain", async () => {
    const findMany = vi.fn(async () => [
      {
        nodes: ["mod.ban", "mod.kick"],
        polarity: "Grant",
        position: 0,
        assignments: [
          { targetType: "USER", targetId: "target-user", expiresAt: null },
        ],
        conditions: null,
        expiresAt: null,
        schedule: null,
        timezone: null,
        whitelistScopes: [],
        builtin: false,
      },
    ]);
    const repository = new PermitRepository(
      { permit: { findMany } } as any,
      { get: vi.fn(async () => null) } as any,
    );

    const results = await repository.explainPermitNodes(
      {
        guildId: "guild",
        userId: "target-user",
        memberPermissions: null,
      },
      ["mod.ban", "mod.kick", "admin.config"],
    );

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(results.get("mod.ban")?.allowed).toBe(true);
    expect(results.get("mod.kick")?.allowed).toBe(true);
    expect(results.get("admin.config")?.allowed).toBe(false);
  });

  it("stops the manager bypass when enforcement is on", async () => {
    const repository = new PermitRepository(
      { permit: { findMany: vi.fn(async () => []) } } as any,
      { get: vi.fn(async () => null) } as any,
    );

    const results = await repository.explainPermitNodes(
      {
        guildId: "guild",
        userId: "manager",
        memberPermissions: { has: () => true },
        managerBypass: false,
      },
      ["mod.ban"],
    );

    const result = results.get("mod.ban");
    expect(result?.allowed).toBe(false);
    expect(
      result?.rows.some(
        (row) => row.tier === "manager" && row.verdict === "allow",
      ),
    ).toBe(false);
  });
});
