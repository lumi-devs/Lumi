import { ComponentType } from "discord.js";
import { describe, expect, it } from "vitest";
import {
  CreateSubmitId,
  readCreateDraft,
} from "../../src/admin/panel/permit/draft.ts";

type FakeOption = { value: string; default?: boolean };
type FakeComponent = {
  type: ComponentType;
  customId?: string;
  options?: FakeOption[];
  components?: FakeComponent[];
};

function select(customId: string, options: FakeOption[]): FakeComponent {
  return { type: ComponentType.StringSelect, customId, options };
}

function button(customId: string): FakeComponent {
  return { type: ComponentType.Button, customId };
}

function card(rows: FakeComponent[]): never {
  return {
    components: [
      {
        type: ComponentType.Container,
        components: rows.map((row) => ({
          type: ComponentType.ActionRow,
          components: [row],
        })),
      },
    ],
  } as never;
}

describe("permit create draft", () => {
  it("reads namespace, nodes, polarity, and name out of the card", () => {
    const message = card([
      select("permit_create_namespace", [
        { value: "mod", default: true },
        { value: "tickets" },
      ]),
      select("permit_create_node", [
        { value: "mod.ban", default: true },
        { value: "mod.kick" },
      ]),
      select("permit_create_node_remove", [{ value: "mod.ban" }]),
      select("permit_create_polarity", [
        { value: "Grant" },
        { value: "Deny", default: true },
      ]),
      button(`${CreateSubmitId}:Night shift`),
    ]);

    expect(readCreateDraft(message)).toEqual({
      kind: "create",
      namespace: "mod",
      nodes: ["mod.ban"],
      polarity: "Deny",
      name: "Night shift",
    });
  });

  it("returns no name when the submit button carries none", () => {
    const message = card([
      select("permit_create_namespace", [{ value: "mod", default: true }]),
      select("permit_create_node", []),
      select("permit_create_polarity", [{ value: "Grant", default: true }]),
      button(CreateSubmitId),
    ]);

    expect(readCreateDraft(message)?.name).toBeUndefined();
  });

  it("returns null when the card has no namespace selector", () => {
    expect(readCreateDraft(card([button(CreateSubmitId)]))).toBeNull();
    expect(readCreateDraft(null)).toBeNull();
  });
});
