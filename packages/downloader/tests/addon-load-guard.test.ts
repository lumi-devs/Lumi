import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModuleLoader } from "@lumi/module-runtime";
import { afterEach, describe, expect, it } from "vitest";
import { validateAddon } from "../src/validate.js";

const describeBun = describe.skipIf(typeof Bun === "undefined");

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function addonRoot(name: string, source: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lumi-load-guard-"));
  roots.push(root);
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "manifest.json"),
    JSON.stringify({
      apiVersion: 2,
      name,
      displayName: name,
      emoji: "🧪",
      description: `${name} add-on`,
      version: "1.0.0",
      entry: "index.ts",
    }),
  );
  await writeFile(
    join(dir, "index.ts"),
    source ??
      `export default { name: "${name}", commands: [], listeners: [], onLoad: async () => [], onUnload: async () => {} };\n`,
  );
  return root;
}

describeBun("add-on validation on load", () => {
  it("refuses to load an add-on when no validator is configured", async () => {
    const root = await addonRoot("demo", "");
    const loader = new ModuleLoader({ botVersion: "2.0.0" });
    loader.addRoot(root, "addon");

    await expect(loader.discover()).rejects.toThrow(/without an add-on validator/);
  });

  it("refuses to load an add-on with blocked findings", async () => {
    const root = await addonRoot("demo", "");
    await symlink(join(root, "demo", "index.ts"), join(root, "demo", "copy.ts"));
    const loader = new ModuleLoader({ botVersion: "2.0.0" });
    loader.addRoot(root, "addon");
    loader.setAddonValidator(validateAddon);

    await expect(loader.discover()).rejects.toThrow(/symbolic links/);
  });

  it("loads an add-on whose findings are advisory only", async () => {
    const root = await addonRoot(
      "demo",
      'import "node:fs";\nexport default { name: "demo", commands: [], listeners: [], onLoad: async () => [], onUnload: async () => {} };\n',
    );
    const loader = new ModuleLoader({ botVersion: "2.0.0" });
    loader.addRoot(root, "addon");
    loader.setAddonValidator(validateAddon);

    const discovered = await loader.discover();

    expect(discovered.map((module) => module.manifest.name)).toEqual(["demo"]);
  });
});
