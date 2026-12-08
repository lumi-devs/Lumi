import type { CardReply } from "@lumi/ui";
import { describe, expect, it } from "vitest";
import {
  formatFieldValue,
  renderModuleDetail,
} from "../../src/admin/panel/moduleSettings.ts";
import type { BotServices } from "../../src/core/contracts.ts";

interface JsonComponent {
  custom_id?: string;
  content?: string;
  label?: string;
  components?: JsonComponent[];
  accessory?: { custom_id?: string };
}

const walk = (card: CardReply): JsonComponent[] => {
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
  walk(card)
    .map((component) => component.content ?? "")
    .filter(Boolean)
    .join("\n");

const ids = (card: CardReply): string[] =>
  walk(card)
    .flatMap((component) => [
      component.custom_id,
      component.accessory?.custom_id,
    ])
    .filter((id): id is string => typeof id === "string");

const fields = [
  {
    key: "enabled",
    label: "Enabled by default",
    type: "boolean" as const,
    default: true,
  },
  {
    key: "logChannelId",
    label: "Log channel",
    type: "channel" as const,
    default: null,
  },
  {
    key: "immuneRoleIds",
    label: "Immune roles",
    type: "multi-role" as const,
    default: [],
  },
  {
    key: "limit",
    label: "Limit",
    type: "number" as const,
    default: 10,
  },
  {
    key: "note",
    label: "Note",
    type: "string" as const,
    default: undefined,
  },
];

const loaded = {
  manifest: {
    name: "demo",
    displayName: "Demo",
    emoji: "•",
    description: "Demo module",
    version: "1.0.0",
    configFields: fields,
  },
};

const services = () =>
  ({
    moduleLoader: {
      listAll: () => [loaded],
      getModule: () => loaded,
      isEnabled: () => true,
    },
    configService: { get: async () => undefined },
  }) as unknown as BotServices;

const interaction = () => ({
  guildId: "1",
  guild: null,
  user: { id: "1" },
});

describe("formatFieldValue", () => {
  it("renders booleans as on and off", () => {
    expect(formatFieldValue(fields[0]!, true)).toBe("On");
    expect(formatFieldValue(fields[0]!, false)).toBe("Off");
  });

  it("renders an unset channel or role as None, never not set", () => {
    expect(formatFieldValue(fields[1]!, null)).toBe("None");
    expect(formatFieldValue(fields[2]!, [])).toBe("None");
    expect(formatFieldValue(fields[1]!, "123")).toBe("<#123>");
  });

  it("renders real numbers and empty strings as values", () => {
    expect(formatFieldValue(fields[3]!, 10)).toBe("`10`");
    expect(formatFieldValue(fields[3]!, 0)).toBe("`0`");
    expect(formatFieldValue(fields[4]!, "")).toBe("Empty");
  });
});

describe("renderModuleDetail", () => {
  it("shows the group label, current values, and a persistent action row", async () => {
    const card = await renderModuleDetail(
      interaction() as never,
      services(),
      "demo",
      0,
    );
    const text = textOf(card);
    const customIds = ids(card);

    expect(text).toContain("**General 1/2**");
    expect(text).toContain("**Enabled by default** — On");
    expect(text).toContain("**Log channel** — None");
    expect(text).toContain("**Limit** — `10`");
    expect(text).not.toContain("Not set");
    expect(text).not.toContain("not set");

    expect(customIds).toContain("lumi:modtoggle:demo:0");
    expect(customIds).toContain("lumi:modreset:demo:0");
    expect(customIds).toContain("lumi:mods:0");
    expect(customIds).toContain("lumi:modbool:demo:enabled:0");
    expect(customIds).toContain("lumi:modfield:demo:logChannelId:0");
  });

  it("keeps the action row on a later settings page", async () => {
    const card = await renderModuleDetail(
      interaction() as never,
      services(),
      "demo",
      1,
    );
    const customIds = ids(card);

    expect(customIds).toContain("lumi:modpage:demo:prev:0");
    expect(customIds).toContain("lumi:modtoggle:demo:1");
    expect(customIds).toContain("lumi:modreset:demo:1");
  });
});
