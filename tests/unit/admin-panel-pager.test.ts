import type { ModuleSummary } from "@lumi/module-runtime";
import type { CardReply } from "@lumi/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAddonInteraction } from "../../src/admin/panel/addons.ts";
import { handleModuleAction } from "../../src/admin/panel/moduleActions.ts";
import { ModulesPerPage } from "../../src/admin/panel/modules.ts";
import type { BotServices } from "../../src/core/contracts.ts";

interface JsonComponent {
  custom_id?: string;
  content?: string;
  components?: JsonComponent[];
  accessory?: { custom_id?: string };
}

const customIds = (card: CardReply): string[] => {
  const ids: string[] = [];
  const walk = (components: readonly JsonComponent[]): void => {
    for (const component of components) {
      if (component.custom_id) ids.push(component.custom_id);
      if (component.accessory?.custom_id) ids.push(component.accessory.custom_id);
      if (component.components) walk(component.components);
    }
  };
  for (const container of card.components) {
    walk((container.toJSON() as unknown as { components: JsonComponent[] }).components);
  }
  return ids;
};

const textOf = (card: CardReply): string => {
  const texts: string[] = [];
  const walk = (components: readonly JsonComponent[]): void => {
    for (const component of components) {
      if (typeof component.content === "string") texts.push(component.content);
      if (component.components) walk(component.components);
    }
  };
  for (const container of card.components) {
    walk((container.toJSON() as unknown as { components: JsonComponent[] }).components);
  }
  return texts.join("\n");
};

const summary = (name: string, category: string): ModuleSummary => ({
  name,
  displayName: name.toUpperCase(),
  emoji: "•",
  description: `${name} module`,
  version: "1.0.0",
  category,
  configFields: [],
  origin: "bundled",
});

const modules = Array.from({ length: 6 }, (_, index) =>
  summary(`module-${index}`, "Utility"),
);

const panelInteraction = () => {
  const editReply = vi.fn(async () => undefined);
  return {
    customId: "",
    guildId: "1",
    channelId: "2",
    user: { id: "1" },
    member: null,
    guild: null,
    deferred: false,
    replied: false,
    isStringSelectMenu: () => false,
    deferUpdate: vi.fn(async () => undefined),
    editReply,
  };
};

const addonInteraction = () => {
  const editReply = vi.fn(async () => undefined);
  return {
    customId: "",
    guildId: "1",
    channelId: "2",
    user: { id: "1" },
    message: undefined,
    deferred: false,
    replied: false,
    deferUpdate: vi.fn(async () => undefined),
    editReply,
    isStringSelectMenu: () => false,
  };
};

const demoFields = Array.from({ length: 8 }, (_, index) => ({
  key: `field-${index}`,
  label: `Setting ${index}`,
  type: "string" as const,
  description: `Setting ${index} description`,
  default: `default-${index}`,
}));

const demoModule = {
  manifest: {
    name: "demo",
    displayName: "Demo",
    emoji: "•",
    description: "Demo module",
    version: "1.0.0",
    configFields: demoFields,
  },
};

const moduleServices = () =>
  ({
    moduleLoader: {
      listGlobal: () => modules,
      listAll: () => [demoModule],
      getModule: () => demoModule,
      isEnabled: (_guildId: string, name: string) => name !== "module-1",
    },
    configService: { getAll: async () => ({}), get: async () => undefined },
  }) as unknown as BotServices;

const repoModules = Array.from({ length: 6 }, (_, index) => ({
  name: `addon-${index}`,
  displayName: `Addon ${index}`,
  emoji: "•",
  description: `Addon ${index} description`,
  version: "1.0.0",
  installed: false,
}));

const addonServices = () =>
  ({
    addons: {
      listRepoModules: async () => repoModules,
      listRepos: async () => [],
      listInstalled: async () => [],
      listFindings: async () => [],
      getAutoUpdate: async () => ({
        enabled: false,
        intervalMinutes: 360,
        lastCheckedAt: null,
      }),
    },
  }) as unknown as BotServices;

describe("admin panel pager custom ids", () => {
  const originalOwners = process.env.OWNER_IDS;

  beforeEach(() => {
    process.env.OWNER_IDS = "1";
  });

  afterEach(() => {
    if (originalOwners === undefined) delete process.env.OWNER_IDS;
    else process.env.OWNER_IDS = originalOwners;
  });

  it("routes module list next and previous ids to the requested page", async () => {
    const next = panelInteraction();
    next.customId = `lumi:mods:next:1`;
    await handleModuleAction(next as never, moduleServices(), {
      guildId: "1",
      action: "mods",
      target: "next",
      extra: "1",
      extra2: "",
    });
    const nextCard = (next.editReply.mock.calls[0] as unknown as [CardReply])[0];
    const nextIds = customIds(nextCard);
    expect(nextIds).toContain(`lumi:modopen:module-${ModulesPerPage}:0`);
    expect(nextIds).not.toContain("lumi:modopen:module-0:0");
    expect(nextIds).toContain("lumi:mods:prev:0");
    expect(nextIds).toContain("lumi:mods:next:2");

    const prev = panelInteraction();
    prev.customId = `lumi:mods:prev:0`;
    await handleModuleAction(prev as never, moduleServices(), {
      guildId: "1",
      action: "mods",
      target: "prev",
      extra: "0",
      extra2: "",
    });
    const prevCard = (prev.editReply.mock.calls[0] as unknown as [CardReply])[0];
    const prevIds = customIds(prevCard);
    expect(prevIds).toContain("lumi:modopen:module-0:0");
    expect(prevIds).not.toContain(`lumi:modopen:module-${ModulesPerPage}:0`);
  });

  it("clamps a module list page beyond the last page", async () => {
    const interaction = panelInteraction();
    interaction.customId = "lumi:mods:next:99";
    await handleModuleAction(interaction as never, moduleServices(), {
      guildId: "1",
      action: "mods",
      target: "next",
      extra: "99",
      extra2: "",
    });
    const card = (interaction.editReply.mock.calls[0] as unknown as [CardReply])[0];
    const ids = customIds(card);
    expect(ids).toContain("lumi:modopen:module-5:0");
    expect(ids).toContain("lumi:mods:prev:0");
  });

  it("routes module settings page ids back to the same module", async () => {
    const interaction = panelInteraction();
    interaction.customId = "lumi:modpage:demo:next:1";
    await handleModuleAction(interaction as never, moduleServices(), {
      guildId: "1",
      action: "modpage",
      target: "demo",
      extra: "next",
      extra2: "1",
    });
    const card = (interaction.editReply.mock.calls[0] as unknown as [CardReply])[0];
    const ids = customIds(card);
    expect(ids).toContain("lumi:modpage:demo:prev:0");
    expect(textOf(card)).toContain("**Setting 4**");
    expect(textOf(card)).not.toContain("**Setting 0**");
    expect(textOf(card)).not.toContain("not set");
  });

  it("routes add-on browse next and previous ids to the requested page", async () => {
    const next = addonInteraction();
    next.customId = "lumi:addon:browse:repo:next:1";
    await handleAddonInteraction(next as never, addonServices());
    const nextCard = (next.editReply.mock.calls[0] as unknown as [CardReply])[0];
    const nextIds = customIds(nextCard);
    expect(nextIds).toContain(
      `lumi:addon:install:repo:addon-${ModulesPerPage}:1`,
    );
    expect(nextIds).not.toContain("lumi:addon:install:repo:addon-0:1");
    expect(nextIds).toContain("lumi:addon:browse:repo:prev:0");

    const prev = addonInteraction();
    prev.customId = "lumi:addon:browse:repo:prev:0";
    await handleAddonInteraction(prev as never, addonServices());
    const prevCard = (prev.editReply.mock.calls[0] as unknown as [CardReply])[0];
    const prevIds = customIds(prevCard);
    expect(prevIds).toContain("lumi:addon:install:repo:addon-0:0");
    expect(prevIds).not.toContain(
      `lumi:addon:install:repo:addon-${ModulesPerPage}:0`,
    );
    expect(prevIds).toContain("lumi:addon:browse:repo:next:1");
  });
});
