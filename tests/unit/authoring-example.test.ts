import { readFileSync } from "node:fs";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { validateManifest } from "@lumi/module-runtime";
import { describe, expect, it } from "vitest";
import moduleDefinition from "./fixtures/authoring-example/index.ts";

const manifest = validateManifest(
  JSON.parse(
    readFileSync(
      new URL("./fixtures/authoring-example/manifest.json", import.meta.url),
      "utf-8",
    ),
  ),
);

describe("docs/authoring/module.md example", () => {
  it("matches its manifest", () => {
    expect(moduleDefinition.name).toBe(manifest.name);
    expect(moduleDefinition.version).toBe(manifest.version);
    expect(moduleDefinition.commands.length).toBeGreaterThan(0);
  });

  it("registers every command with a slash payload", () => {
    const names = moduleDefinition.commands.map(
      (command) => command.data.toJSON().name,
    );
    expect(names).toContain("highlight");
    for (const command of moduleDefinition.commands) {
      expect(command.data.toJSON().description.length).toBeGreaterThan(0);
    }
  });

  it("declares a component matcher the registry can route", () => {
    for (const component of moduleDefinition.components ?? []) {
      expect(
        Boolean(component.customIdPrefix) ||
          component.customIdPattern instanceof RegExp,
      ).toBe(true);
    }
  });

  it("hands back disposers from onLoad", async () => {
    const services = createMockModuleServices();
    const disposers = await moduleDefinition.onLoad(services);
    expect(disposers.length).toBeGreaterThan(0);
    for (const dispose of disposers) await dispose();
  });

  it("runs its scheduled task against the module mock", async () => {
    const services = createMockModuleServices();
    for (const task of moduleDefinition.tasks) {
      await task.handler(services);
    }
  });
});
