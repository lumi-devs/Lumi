import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddonManager } from "../src/manager.js";
import { AddonStorage } from "../src/storage.js";
import type { AddonRuntime } from "../src/types.js";

const describeBun = describe.skipIf(typeof Bun === "undefined");

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

interface FakeRuntime extends AddonRuntime {
  readonly mounted: Set<string>;
  mountError?: Error;
  unmountError?: Error;
}

function fakeRuntime(): FakeRuntime {
  const runtime: FakeRuntime = {
    mounted: new Set<string>(),
    async mount(name) {
      if (runtime.mountError) throw runtime.mountError;
      runtime.mounted.add(name);
    },
    async unmount(name) {
      if (runtime.unmountError) throw runtime.unmountError;
      runtime.mounted.delete(name);
    },
    async reload() {},
    has: (name) => runtime.mounted.has(name),
  };
  return runtime;
}

function fakePrisma() {
  const modules = new Map<string, Record<string, unknown>>();
  const repo = {
    id: 1,
    name: "demo",
    url: "https://example.com/demo.git",
    branch: null,
    commit: "abc1234",
  };
  return {
    modules,
    prisma: {
      downloaderRepo: {
        findUnique: async () => repo,
        findMany: async () => [{ name: repo.name }],
        update: async () => repo,
      },
      downloaderModule: {
        findUnique: async ({ where }: { where: { name: string } }) =>
          modules.get(where.name) ? { ...modules.get(where.name), repo } : null,
        findMany: async () => [...modules.values()],
        count: async () => modules.size,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = { ...data, installedAt: new Date(), pinned: false };
          modules.set(String(data.name), row);
          return row;
        },
        update: async ({ where }: { where: { name: string } }) =>
          modules.get(where.name),
        delete: async ({ where }: { where: { name: string } }) => {
          if (!modules.has(where.name)) throw new Error("record not found");
          modules.delete(where.name);
          return {};
        },
      },
    },
  };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "lumi-install-"));
  roots.push(root);
  const addon = join(root, "data", "repos", "demo", "demo-addon");
  await mkdir(addon, { recursive: true });
  await writeFile(
    join(addon, "manifest.json"),
    JSON.stringify({
      apiVersion: 3,
      name: "demo-addon",
      displayName: "Demo",
      emoji: "🧪",
      description: "Demo add-on",
      version: "1.0.0",
      entry: "index.ts",
    }),
  );
  await writeFile(join(addon, "index.ts"), "export default {};\n");
  const runtime = fakeRuntime();
  const { prisma, modules } = fakePrisma();
  const manager = new AddonManager({
    prisma: prisma as never,
    redis: {} as never,
    runtime: () => runtime,
    root,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return {
    root,
    runtime,
    prisma,
    modules,
    manager,
    storage: new AddonStorage(root),
  };
}

describeBun("AddonManager install lifecycle", () => {
  it("installs the staged copy and mounts it", async () => {
    const { runtime, modules, manager, storage } = await setup();

    const report = await manager.install("demo", "demo-addon");

    expect(report.name).toBe("demo-addon");
    expect(modules.has("demo-addon")).toBe(true);
    expect(runtime.mounted.has("demo-addon")).toBe(true);
    expect(
      await readdir(storage.addonDir("demo-addon")).catch(() => null),
    ).toContain("manifest.json");
  });

  it("unmounts before deleting files when mount fails", async () => {
    const { runtime, modules, manager, storage } = await setup();
    const order: string[] = [];
    runtime.mountError = new Error("mount exploded");
    runtime.unmount = async (name) => {
      order.push(
        await readdir(storage.addonDir(name)).then(
          () => "files-present",
          () => "files-gone",
        ),
      );
    };

    await expect(manager.install("demo", "demo-addon")).rejects.toThrow(
      "mount exploded",
    );

    expect(order).toEqual(["files-present"]);
    expect(modules.has("demo-addon")).toBe(false);
    expect(
      await readdir(storage.addonDir("demo-addon")).catch(() => null),
    ).toBe(null);
  });

  it("aborts uninstall when unmount fails", async () => {
    const { runtime, modules, manager, storage } = await setup();
    await manager.install("demo", "demo-addon");
    runtime.unmountError = new Error("unmount exploded");

    await expect(manager.uninstall("demo-addon")).rejects.toThrow(
      "unmount exploded",
    );

    expect(modules.has("demo-addon")).toBe(true);
    expect(
      await readdir(storage.addonDir("demo-addon")).catch(() => null),
    ).toContain("manifest.json");
  });

  it("removes the record last on uninstall", async () => {
    const { runtime, modules, manager, storage } = await setup();
    await manager.install("demo", "demo-addon");
    const removedWhen: string[] = [];
    const originalDelete = async (name: string) => {
      removedWhen.push(
        await readdir(storage.addonDir(name)).then(
          () => "files-present",
          () => "files-gone",
        ),
      );
    };
    runtime.unmount = async (name) => {
      await originalDelete(name);
    };

    await manager.uninstall("demo-addon");

    expect(removedWhen).toEqual(["files-present"]);
    expect(modules.has("demo-addon")).toBe(false);
    expect(
      await readdir(storage.addonDir("demo-addon")).catch(() => null),
    ).toBe(null);
    expect(
      await readdir(`${storage.addonDir("demo-addon")}.old`).catch(() => null),
    ).toBe(null);
  });
});

describeBun("AddonStorage.commitModule", () => {
  it("replaces the live directory without leaving a temporary copy", async () => {
    const root = await mkdtemp(join(tmpdir(), "lumi-commit-"));
    roots.push(root);
    const storage = new AddonStorage(root);
    const target = storage.addonDir("demo-addon");
    const staging = join(storage.addonsDir, ".staging", "demo-addon-1");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "version.txt"), "old");
    await mkdir(staging, { recursive: true });
    await writeFile(join(staging, "version.txt"), "new");

    await storage.commitModule(staging, target);

    expect(await readdir(target)).toEqual(["version.txt"]);
    expect(await readdir(`${target}.old`).catch(() => null)).toBe(null);
    expect(await readdir(staging).catch(() => null)).toBe(null);
  });
});
