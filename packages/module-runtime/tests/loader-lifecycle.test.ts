import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModuleDefinition, ModuleServices } from "@lumi/module-kit";
import { afterEach, describe, expect, it } from "vitest";
import { type LoadedModule, ModuleLoader } from "../src/loader.js";
import type { ModuleManifest } from "../src/manifest.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function fakeServices(): ModuleServices {
  return {
    moduleName: "host",
    client: {} as never,
    data: {} as never,
    logger: {} as never,
    helpers: {} as never,
  } as unknown as ModuleServices;
}

function makeLoaded(
  name: string,
  opts: {
    version?: string;
    minBotVersion?: string;
    maxBotVersion?: string;
    dependencies?: Record<string, string>;
    conflicts?: string[];
    onLoad?: () => Promise<Array<() => Promise<void> | void>>;
    onUnload?: () => Promise<void>;
    path?: string;
  } = {},
): LoadedModule {
  const manifest: ModuleManifest = {
    apiVersion: 2,
    name,
    displayName: name,
    emoji: "🧪",
    description: `${name} module`,
    version: opts.version ?? "1.0.0",
    minBotVersion: opts.minBotVersion,
    maxBotVersion: opts.maxBotVersion,
    entry: "index.ts",
    dependencies: opts.dependencies ?? {},
    conflicts: opts.conflicts ?? [],
    requirements: [],
    capabilities: [],
    configFields: [],
  };
  const definition: ModuleDefinition = {
    name,
    displayName: name,
    emoji: "🧪",
    description: `${name} module`,
    version: opts.version ?? "1.0.0",
    commands: [],
    listeners: [],
    config: {} as never,
    tasks: [],
    onLoad: opts.onLoad ?? (async () => []),
    onUnload: opts.onUnload ?? (async () => {}),
  };
  return {
    manifest,
    definition,
    path: opts.path ?? `/tmp/${name}`,
    origin: "bundled",
    guildsDisabled: new Set(),
  };
}

async function writeModuleDir(
  parent: string,
  name: string,
  opts: {
    version?: string;
    dependencies?: Record<string, string>;
    conflicts?: string[];
    code?: string;
  } = {},
): Promise<string> {
  const dir = join(parent, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "manifest.json"),
    JSON.stringify({
      apiVersion: 2,
      name,
      displayName: name,
      emoji: "🧪",
      description: `${name} module`,
      version: opts.version ?? "1.0.0",
      entry: "index.ts",
      dependencies: opts.dependencies ?? {},
      conflicts: opts.conflicts ?? [],
    }),
  );
  await writeFile(
    join(dir, "index.ts"),
    opts.code ??
      `export default { name: "${name}", commands: [], listeners: [], onLoad: async () => [], onUnload: async () => {} };\n`,
  );
  return dir;
}

describe("ModuleLoader lifecycle", () => {
  it("loads missing dependencies with warning and skips unsatisfied semver", async () => {
    const loader = new ModuleLoader();
    const loaded = await loader.loadAll(
      [
        makeLoaded("base", { version: "1.0.0" }),
        makeLoaded("missing-dep", { dependencies: { ghost: "^1.0.0" } }),
        makeLoaded("bad-semver", { dependencies: { base: "^2.0.0" } }),
      ],
      fakeServices(),
    );

    expect(loaded.map((m) => m.manifest.name)).toEqual([
      "base",
      "missing-dep",
    ]);
  });

  it("unloads transitive dependents in reverse topological order", async () => {
    const loader = new ModuleLoader();
    const order: string[] = [];
    await loader.loadAll(
      [
        makeLoaded("mod-a", {
          onUnload: async () => {
            order.push("mod-a");
          },
        }),
        makeLoaded("mod-b", {
          dependencies: { "mod-a": "^1.0.0" },
          onUnload: async () => {
            order.push("mod-b");
          },
        }),
        makeLoaded("mod-c", {
          dependencies: { "mod-b": "^1.0.0" },
          onUnload: async () => {
            order.push("mod-c");
          },
        }),
      ],
      fakeServices(),
    );

    const removed = await loader.unload("mod-a");
    expect(order).toEqual(["mod-c", "mod-b", "mod-a"]);
    expect(removed.map((m) => m.manifest.name)).toEqual([
      "mod-c",
      "mod-b",
      "mod-a",
    ]);
  });

  it("discoverModule and loadOne preserve existing dependents", async () => {
    const root = await mkdtemp(join(tmpdir(), "lumi-loader-"));
    roots.push(root);
    const loader = new ModuleLoader();
    const unloaded: string[] = [];

    await loader.loadAll(
      [
        makeLoaded("core", {
          onUnload: async () => {
            unloaded.push("core");
          },
        }),
        makeLoaded("plugin", {
          dependencies: { core: "^1.0.0" },
          onUnload: async () => {
            unloaded.push("plugin");
          },
        }),
      ],
      fakeServices(),
    );

    const addonDir = await writeModuleDir(root, "extra", {
      dependencies: { core: "^1.0.0" },
    });
    const discovered = await loader.discoverModule(addonDir, "addon");
    expect(discovered).not.toBeNull();
    const mounted = await loader.loadOne(discovered!, fakeServices());
    expect(mounted?.manifest.name).toBe("extra");

    const removed = await loader.unload("core");
    const removedNames = removed.map((m) => m.manifest.name);
    expect(removedNames).toContain("plugin");
    expect(removedNames).toContain("extra");
    expect(removedNames.indexOf("plugin")).toBeLessThan(
      removedNames.indexOf("core"),
    );
    expect(removedNames.indexOf("extra")).toBeLessThan(
      removedNames.indexOf("core"),
    );
    expect(unloaded).toEqual(["plugin", "core"]);
  });

  it("reload validates before unloading and rolls back if onLoad fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "lumi-reload-"));
    roots.push(root);
    const dir = await writeModuleDir(root, "alpha", {
      version: "1.0.0",
      code: 'export let loads = 0; export default { name: "alpha", commands: [], listeners: [], onLoad: async () => { loads += 1; return [() => {}]; }, onUnload: async () => {} };\n',
    });
    const loader = new ModuleLoader();
    const discovered = await loader.discoverModule(dir, "addon");
    await loader.loadOne(discovered!, fakeServices());
    const originalModule = loader.getModule("alpha");
    const originalDefinition = originalModule?.definition;

    // Rename in manifest should fail before onUnload
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        apiVersion: 2,
        name: "beta",
        displayName: "beta",
        emoji: "🧪",
        description: "beta",
        version: "1.0.0",
        entry: "index.ts",
      }),
    );
    await expect(loader.reload("alpha")).rejects.toThrow("name mismatch");
    expect(loader.getModule("alpha")).toBeDefined();

    // Valid manifest, failing onLoad should roll back to previous working module
    await writeModuleDir(root, "alpha", {
      version: "2.0.0",
      code: 'export default { name: "alpha", commands: [], listeners: [], onLoad: async () => { throw new Error("boom"); }, onUnload: async () => {} };\n',
    });
    await expect(loader.reload("alpha")).rejects.toThrow("boom");
    const rolledBack = loader.getModule("alpha");
    expect(rolledBack).toBeDefined();
    expect(rolledBack?.manifest.version).toBe("1.0.0");
    expect(rolledBack?.definition).toBe(originalDefinition);
  });

  it("gates modules by minBotVersion and maxBotVersion when botVersion is provided", async () => {
    const loader = new ModuleLoader({ botVersion: "2.1.0" });
    const loaded = await loader.loadAll(
      [
        makeLoaded("ok-range", {
          minBotVersion: "2.0.0",
          maxBotVersion: "<3.0.0",
        }),
        makeLoaded("too-new", { minBotVersion: "2.2.0" }),
        makeLoaded("too-old", { maxBotVersion: "2.0.9" }),
      ],
      fakeServices(),
    );

    expect(loaded.map((m) => m.manifest.name)).toEqual(["ok-range"]);

    // Without botVersion configured, version bounds are not enforced
    const unversionedLoader = new ModuleLoader();
    const allLoaded = await unversionedLoader.loadAll(
      [makeLoaded("too-new", { minBotVersion: "99.0.0" })],
      fakeServices(),
    );
    expect(allLoaded.map((m) => m.manifest.name)).toEqual(["too-new"]);
  });
});
