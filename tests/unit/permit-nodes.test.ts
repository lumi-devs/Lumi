import type { ModuleDefinition } from "@lumi/module-kit";
import { describe, expect, it } from "vitest";
import { collectPermitNodes, 
  formatPermitNodeLines,
  formatPermitNodes,
  parseNodeList,
  suggestPermitName,} from "../../src/core/permitNodes.ts";

describe("permit node helpers", () => {
  it("parses comma and whitespace separated node lists", () => {
    expect(parseNodeList("mod.ban, mod.kick\nadmin.config")).toEqual([
      "mod.ban",
      "mod.kick",
      "admin.config",
    ]);
  });

  it("removes duplicate and empty nodes", () => {
    expect(parseNodeList("mod.ban, mod.ban, , *")).toEqual(["mod.ban", "*"]);
  });

  it("formats a compact node summary", () => {
    expect(formatPermitNodes(["mod.ban", "mod.kick", "mod.warn"], 2)).toBe(
      "`mod.ban` `mod.kick` +1",
    );
  });

  it("formats nodes one per line without separators", () => {
    expect(formatPermitNodeLines(["mod.ban", "mod.kick"])).toBe(
      "`mod.ban`\n`mod.kick`",
    );
  });

  it("formats an empty node list", () => {
    expect(formatPermitNodes([])).toBe("*no nodes*");
    expect(formatPermitNodeLines([])).toBe("*no nodes*");
  });

  it("suggests a single name from one node", () => {
    expect(suggestPermitName(["mod.ban"], "Grant")).toBe("Grant mod ban");
  });

  it("suggests a grouped name from multiple nodes", () => {
    expect(suggestPermitName(["mod.ban", "mod.kick"], "Deny")).toBe(
      "Deny mod ban +1",
    );
  });
});

const RuntimeCheckedNodes = [
  "admin.*",
  "admin.config",
  "automod.bypass",
  "mod.ban",
  "mod.case",
  "mod.kick",
  "mod.lock",
  "mod.lockdown",
  "mod.nick",
  "mod.note",
  "mod.purge",
  "mod.quarantine",
  "mod.timeout",
  "mod.unban",
  "mod.vcmute",
  "mod.warn",
  "rolemenu.manage",
  "roles.autorole",
  "roles.bulkrole",
  "roles.voiceroles",
  "security.antinuke.bypass",
  "security.automod.bypass",
  "stats.view",
  "tempvc.admin",
  "tickets.admin",
  "tickets.manage",
];

async function loadDefinitions(): Promise<ModuleDefinition[]> {
  const entries = await Promise.all([
    import("../../modules/community/stats/index.ts"),
    import("../../modules/community/tickets/index.ts"),
    import("../../modules/moderation/mod/index.ts"),
    import("../../modules/role-menus/menu/index.ts"),
    import("../../modules/roles/autorole/index.ts"),
    import("../../modules/roles/bulkrole/index.ts"),
    import("../../modules/roles/voiceroles/index.ts"),
    import("../../modules/security/antinuke/index.ts"),
    import("../../modules/security/automod/index.ts"),
    import("../../modules/utility/nick/index.ts"),
    import("../../modules/utility/tempvc/index.ts"),
  ]);
  return entries.map((entry) => entry.default as ModuleDefinition);
}

async function registeredCatalogue(): Promise<string[]> {
  const definitions = await loadDefinitions();
  const loader = {
    listAll: () => definitions.map((definition) => ({ definition })),
  };
  return collectPermitNodes(loader as never, []);
}

describe("permit node catalogue", () => {
  it("registers every node modules actually check", async () => {
    const catalogue = await registeredCatalogue();
    for (const node of RuntimeCheckedNodes) {
      expect(catalogue).toContain(node);
    }
  });

  it("keeps declared module nodes inside the catalogue", async () => {
    const catalogue = new Set(await registeredCatalogue());
    for (const definition of await loadDefinitions()) {
      const referenced = [
        ...(definition.permitNodes ?? []),
        ...definition.commands
          .map((command) => command.requiredPermit)
          .filter((node): node is string => typeof node === "string"),
      ];
      for (const node of referenced) {
        expect(catalogue.has(node)).toBe(true);
      }
    }
  });
});
