import { CardAccents } from "@lumi/ui";
import { describe, expect, it } from "vitest";
import { deleteCard, detailCard } from "../../src/admin/panel/permit/detailViews.ts";
import type { PermitCardContext } from "../../src/admin/panel/permit/host.ts";

interface JsonComponent {
  type: number;
  content?: string;
  label?: string;
  custom_id?: string;
  components?: JsonComponent[];
  accessory?: JsonComponent;
}

const walk = (card: { components: readonly unknown[] }): JsonComponent[] => {
  const out: JsonComponent[] = [];
  const visit = (list: readonly JsonComponent[]): void => {
    for (const component of list) {
      out.push(component);
      if (component.accessory) out.push(component.accessory);
      if (component.components) visit(component.components);
    }
  };
  for (const container of card.components) {
    const json = (
      container as { toJSON(): { components: JsonComponent[] } }
    ).toJSON();
    visit(json.components);
  }
  return out;
};

const accentOf = (card: { components: readonly unknown[] }): number | undefined =>
  (
    (card.components[0] as { toJSON(): unknown }).toJSON() as {
      accent_color?: number;
    }
  ).accent_color;

const textOf = (card: { components: readonly unknown[] }): string =>
  walk(card)
    .filter((component) => component.type === 10)
    .map((component) => component.content ?? "")
    .join("\n");

const buttons = (card: { components: readonly unknown[] }) =>
  walk(card).filter((component) => component.type === 2);

const permit = {
  id: 7,
  number: 3,
  name: "Staff access",
  nodes: ["mod.ban", "mod.kick"],
  polarity: "Grant" as const,
  builtin: false,
  expiresAt: null,
  schedule: null,
  timezone: null,
  whitelistScopes: [],
  conditions: null,
  assignments: [
    {
      targetType: "USER" as const,
      targetId: "42",
      grantedBy: "1",
      grantedAt: new Date("2026-12-01T00:00:00Z"),
      expiresAt: null,
    },
    {
      targetType: "ROLE" as const,
      targetId: "43",
      grantedBy: "1",
      grantedAt: new Date("2026-12-02T00:00:00Z"),
      expiresAt: null,
    },
  ],
};

const context = () =>
  ({
    guildId: "1",
    permitRepo: { getPermit: async () => permit },
    canManagePrivilegedPermit: () => true,
    missingPermitCard: () => ({}) as never,
    privilegedPermitError: () => ({}) as never,
  }) as unknown as PermitCardContext;

describe("permit detail card", () => {
  it("groups settings and assignments without placeholder values", async () => {
    const card = await detailCard(context(), 7);
    const text = textOf(card);

    expect(text).toContain("**Settings**");
    expect(text).toContain("**Assignments**");
    expect(text).toContain("**Polarity** — Grant");
    expect(text).toContain("**Expires** — Never");
    expect(text).not.toContain("not set");
  });
});

describe("permit delete card", () => {
  it("is a danger confirmation with the action first and the consequence stated", async () => {
    const card = await deleteCard(context(), 7);

    expect(accentOf(card)).toBe(CardAccents.danger);
    expect(textOf(card)).toContain("all 2 assignments");
    expect(buttons(card).map((button) => button.label)).toEqual([
      "Delete permit",
      "Cancel",
    ]);
    expect(buttons(card)[0]?.custom_id).toBe("permit_confirm_delete:7");
    expect(buttons(card)[1]?.custom_id).toBe("permit_view:7");
  });
});
