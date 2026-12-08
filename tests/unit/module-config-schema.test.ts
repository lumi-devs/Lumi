import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { assertModuleConfigSchema } from "../../src/core/modules.ts";

const ModulesRoot = new URL("../../modules/", import.meta.url);

interface Manifest {
  name: string;
  configFields?: unknown[];
}

interface Definition {
  config?: unknown;
}

async function readModules(): Promise<
  Array<{ path: string; manifest: Manifest; definition: Definition }>
> {
  const modules: Array<{
    path: string;
    manifest: Manifest;
    definition: Definition;
  }> = [];
  for (const category of readdirSync(ModulesRoot, { withFileTypes: true })) {
    if (!category.isDirectory()) continue;
    const categoryPath = join(ModulesRoot.pathname, category.name);
    for (const entry of readdirSync(categoryPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const modulePath = join(categoryPath, entry.name);
      let names: string[];
      try {
        names = readdirSync(modulePath);
      } catch {
        continue;
      }
      if (!names.includes("manifest.json") || !names.includes("index.ts")) {
        continue;
      }
      const manifest = JSON.parse(
        readFileSync(join(modulePath, "manifest.json"), "utf8"),
      ) as Manifest;
      const loaded = (await import(
        pathToFileURL(join(modulePath, "index.ts")).href
      )) as { default: Definition };
      modules.push({
        path: `${category.name}/${entry.name}`,
        manifest,
        definition: loaded.default,
      });
    }
  }
  return modules;
}

const Modules = await readModules();

describe("bundled module config schemas", () => {
  it("discovers every bundled module", () => {
    expect(Modules.length).toBeGreaterThan(20);
  });

  it("declares a Zod schema whenever the manifest publishes config fields", () => {
    for (const module of Modules) {
      expect(
        () =>
          assertModuleConfigSchema({
            manifest: {
              name: module.manifest.name,
              configFields: module.manifest.configFields ?? [],
            },
            definition: module.definition,
          } as never),
        `${module.path} must expose a Zod config schema`,
      ).not.toThrow();
    }
  });

  it("parses each schema's own defaults without throwing", () => {
    for (const module of Modules) {
      const schema = module.definition.config;
      if (!(schema instanceof z.ZodType)) continue;
      expect(() => schema.parse({})).not.toThrow();
    }
  });
});
