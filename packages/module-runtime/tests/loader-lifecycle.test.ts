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
    db: {} as never,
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
    apiVersion: 3,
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
      apiVersion: 3,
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
  it("throws when a dependency is missing or unsatisfied", async () => {
    const loader = testLoader();
    const loading = loader.loadAll([
      makeLoaded("base", { version: "1.0.0" }),
      makeLoaded("missing-dep", { dependencies: { ghost: "^1.0.0" } }),
      makeLoaded("bad-semver", { dependencies: { base: "^2.0.0" } }),
    ]);

    await expect(loading).rejects.toThrow(/missing-dep/);
    await expect(loading).rejects.toThrow(/bad-semver/);
    expect(loader.listAll().map((m) => m.manifest.name)).toEqual(["base"]);
  });

  it("fails a module whose onLoad never settles", async () => {
    const loader = testLoader({ moduleInitTimeoutMs: 20 });

    await expect(
      loader.loadAll([
        makeLoaded("slow", {
          onLoad: (() => new Promise(() => {})) as unknown as () => Promise<
            Array<() => Promise<void> | void>
          >,
        }),
      ]),
    ).rejects.toThrow(/slow.*timed out/);
    expect(loader.listAll().map((m) => m.manifest.name)).toEqual([]);
  });

  it("throws on a dependency cycle", async () => {
    const loader = testLoader();
    await expect(
      loader.loadAll([
        makeLoaded("cycle-a", { dependencies: { "cycle-b": "^1.0.0" } }),
        makeLoaded("cycle-b", { dependencies: { "cycle-a": "^1.0.0" } }),
      ]),
    ).rejects.toThrow(/cycle/);
  });

  it("unloads transitive dependents in reverse topological order", async () => {
    const loader = testLoader();
    const order: string[] = [];
    await loader.loadAll([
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
    ]);

    const removed = await loader.unload("mod-a");
    expect(order).toEqual(["mod-c", "mod-b", "mod-a"]);
    expect(removed.map((m) => m.manifest.name)).toEqual([
      "mod-c",
      "mod-b",
      "mod-a",
    ]);
  });

  it("discovery and loadOne preserve existing dependents", async () => {
    const root = await mkdtemp(join(tmpdir(), "lumi-loader-"));
    roots.push(root);
    const loader = testLoader();
    const unloaded: string[] = [];
    loader.addRoot(root, "bundled");

    await loader.loadAll([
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
    ]);

    await writeModuleDir(root, "extra", {
      dependencies: { core: "^1.0.0" },
    });
    const discovered = await loader.discover();
    const extra = discovered.find((module) => module.manifest.name === "extra");
    expect(extra).toBeDefined();
    const mounted = await loader.loadOne(extra!);
    expect(mounted.manifest.name).toBe("extra");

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
    const loader = testLoader();
    loader.addRoot(root, "bundled");
    const discovered = await loader.discover();
    const alpha = discovered.find((module) => module.manifest.name === "alpha");
    await loader.loadOne(alpha!);
    const originalModule = loader.getModule("alpha");
    const originalDefinition = originalModule?.definition;

    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        apiVersion: 3,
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

  it("rejects modules outside the bot version bounds", async () => {
    const loader = testLoader({ botVersion: "2.1.0" });
    await expect(
      loader.loadAll([
        makeLoaded("ok-range", {
          minBotVersion: "2.0.0",
          maxBotVersion: "<3.0.0",
        }),
        makeLoaded("too-new", { minBotVersion: "2.2.0" }),
        makeLoaded("too-old", { maxBotVersion: "2.0.9" }),
      ]),
    ).rejects.toThrow(/too-new/);
    expect(loader.listAll().map((m) => m.manifest.name)).toEqual(["ok-range"]);

    await expect(
      unversionedLoader().loadAll([
        makeLoaded("too-new", { minBotVersion: "99.0.0" }),
      ]),
    ).rejects.toThrow(/too-new/);
  });

  it.skipIf(typeof Bun === "undefined")(
    "reload busts relative submodule caches across multi-file modules",
    async () => {
    const root = await mkdtemp(join(tmpdir(), "lumi-multifile-reload-"));
    roots.push(root);
    const dir = await writeModuleDir(root, "multifile", {
      version: "1.0.0",
      code: 'import { label } from "./nested/helper.js"; export default { name: "multifile", description: label, commands: [], listeners: [] };\n',
    });
    await mkdir(join(dir, "nested"), { recursive: true });
    await writeFile(join(dir, "config.ts"), 'export const BaseName = "v1";\n');
    await writeFile(
      join(dir, "nested", "helper.ts"),
      'import { BaseName } from "../config.js"; export const label = BaseName;\n',
    );

    const loader = testLoader();
    loader.addRoot(root, "bundled");
    const discovered = await loader.discover();
    const mod = discovered.find((entry) => entry.manifest.name === "multifile");
    await loader.loadOne(mod!);
    expect(loader.getModule("multifile")?.definition.description).toBe("v1");

    await writeFile(
      join(dir, "config.ts"),
      'export const BaseName = "v2"; export const ModPermitNode = "mod.multifile";\n',
    );
    await writeFile(
      join(dir, "nested", "helper.ts"),
      'import { BaseName, ModPermitNode } from "../config.js"; export const label = [BaseName, ModPermitNode].join(":");\n',
    );
    await writeModuleDir(root, "multifile", {
      version: "2.0.0",
      code: 'import { ModPermitNode } from "./config.js"; import { label } from "./nested/helper.js"; export default { name: "multifile", description: label, permitNodes: [ModPermitNode], commands: [], listeners: [] };\n',
    });

    await loader.reload("multifile");
    const reloaded = loader.getModule("multifile");
    expect(reloaded?.manifest.version).toBe("2.0.0");
    expect(reloaded?.definition.description).toBe("v2:mod.multifile");
    expect(reloaded?.definition.permitNodes).toEqual(["mod.multifile"]);
    },
  );

  it("refuses to construct without a bot version", () => {
    expect(() => new ModuleLoader({} as never)).toThrow(/bot version/);
  });
});

function testLoader(
  options: { botVersion?: string; moduleInitTimeoutMs?: number } = {},
): ModuleLoader {
  const loader = new ModuleLoader({
    botVersion: options.botVersion ?? "2.0.0",
    moduleInitTimeoutMs: options.moduleInitTimeoutMs,
  });
  loader.setServicesResolver((name) => ({
    ...fakeServices(),
    moduleName: name,
  }));
  return loader;
}

function unversionedLoader(): ModuleLoader {
  return testLoader();
}
