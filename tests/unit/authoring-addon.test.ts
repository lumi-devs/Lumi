import { readFileSync } from "node:fs";
import { validateAddon } from "@lumi/downloader";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { validateManifest } from "@lumi/module-runtime";
import { describe, expect, it } from "vitest";
import addonDefinition from "./fixtures/authoring-addon/index.ts";

const addonDir = new URL("./fixtures/authoring-addon/", import.meta.url);

const manifest = validateManifest(
  JSON.parse(
    readFileSync(new URL("manifest.json", addonDir), "utf-8"),
  ),
);

describe("docs/authoring/addon.md example", () => {
  it("matches its manifest", () => {
    expect(addonDefinition.name).toBe(manifest.name);
    expect(manifest.requirements).toEqual([]);
  });

  it("passes the installer validator with no blocked findings", async () => {
    if (typeof Bun === "undefined") return;
    const validation = await validateAddon(new URL(addonDir).pathname, {
      expectedName: manifest.name,
      installed: false,
    });
    expect(validation.blocked).toEqual([]);
    expect(validation.manifest?.name).toBe(manifest.name);
  });

  it("runs its scheduled task against the module mock", async () => {
    const services = createMockModuleServices();
    for (const task of addonDefinition.tasks) {
      await task.handler(services);
    }
  });
});
