import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateAddon } from "../src/validate.js";

const describeBun = describe.skipIf(typeof Bun === "undefined");

const roots: string[] = [];

async function makeAddon(
  files: Record<string, string>,
  name = "test-addon",
): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), "lumi-addon-"));
  roots.push(parent);
  const dir = join(parent, name);
  await mkdir(dir);
  await writeFile(
    join(dir, "manifest.json"),
    JSON.stringify({
      apiVersion: 2,
      name,
      displayName: "Test addon",
      emoji: "🧪",
      description: "Test addon",
      version: "1.0.0",
      entry: "index.ts",
      ...JSON.parse(files["manifest.json"] ?? "{}"),
    }),
  );
  for (const [path, content] of Object.entries(files)) {
    if (path === "manifest.json") continue;
    const target = join(dir, path);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content);
  }
  if (!("index.ts" in files)) {
    await writeFile(join(dir, "index.ts"), "export default {};\n");
  }
  return dir;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describeBun("validateAddon", () => {
  it("accepts a self-contained addon", async () => {
    const dir = await makeAddon({
      "index.ts": 'import { x } from "./lib.js";\nexport default x;\n',
    });
    await expect(validateAddon(dir)).resolves.toEqual([]);
  });

  it("accepts a flat addon with settings and a category", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        entry: "index.ts",
        category: "Testing",
        configFields: [{ key: "x", label: "X", type: "string" }],
      }),
    });
    await expect(validateAddon(dir)).resolves.toEqual([]);
  });

  it("rejects a manifest without an entry", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ entry: null }),
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("manifest.json"),
    );
  });

  it("rejects symbolic links", async () => {
    const dir = await makeAddon({});
    await symlink(join(dir, "index.ts"), join(dir, "linked.ts"));
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("symbolic links are not allowed"),
    );
  });

  it("rejects imports that escape the addon directory", async () => {
    const dir = await makeAddon({ "index.ts": 'import "../outside.js";\n' });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("escapes the addon directory"),
    );
  });

  it("rejects host-internal imports", async () => {
    const dir = await makeAddon({ "index.ts": 'import "@lumi/db";\n' });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("is internal and cannot be imported"),
    );
  });

  it("rejects undeclared third-party imports", async () => {
    const dir = await makeAddon({ "index.ts": 'import "lodash";\n' });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("not a host runtime package"),
    );
  });

  it("accepts declared external npm requirements", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        requirements: ["lodash@^4.17.21"],
      }),
      "index.ts":
        'import { debounce } from "lodash";\nexport default debounce;\n',
    });
    await expect(validateAddon(dir)).resolves.toEqual([]);
  });

  it("rejects requirements that are not registry package specs", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        requirements: ["../local-package"],
      }),
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("is not a registry package spec"),
    );
  });

  it("rejects a manifest name that does not match the directory", async () => {
    const dir = await makeAddon(
      { "manifest.json": JSON.stringify({ name: "test-addon" }) },
      "other-name",
    );
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining(
        'manifest name "test-addon" must match the directory name',
      ),
    );
  });

  it("scans hidden directories for forbidden imports", async () => {
    const dir = await makeAddon({
      "index.ts": 'import "./.hidden/impl.js";\nexport default {};\n',
      ".hidden/impl.ts": 'import "@lumi/db";\n',
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("is internal and cannot be imported"),
    );
  });

  it("scans JavaScript files for forbidden imports", async () => {
    const dir = await makeAddon({
      "index.ts": "export default {};\n",
      "helper.js": 'import "@lumi/redis";\n',
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("is internal and cannot be imported"),
    );
  });

  it("scans a test-named entry file", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ entry: "main.test.ts" }),
      "main.test.ts": 'import "@lumi/downloader";\nexport default {};\n',
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("is internal and cannot be imported"),
    );
  });

  it("rejects a missing entry file", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ entry: "missing.ts" }),
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("does not exist"),
    );
  });

  it("rejects a non-script entry in the manifest", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ entry: "index.json" }),
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("relative JS/TS path"),
    );
  });

  it("rejects computed import specifiers", async () => {
    const dir = await makeAddon({
      "index.ts": 'const name = "./x.js";\nawait import(name);\n',
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("computed specifier"),
    );
  });

  it("rejects computed import expressions that begin with a literal", async () => {
    const dir = await makeAddon({
      "index.ts": 'const suffix = ".js";\nawait import("./x" + suffix);\n',
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("computed specifier"),
    );
  });

  it("rejects computed require expressions that begin with a literal", async () => {
    const dir = await makeAddon({
      "index.ts": 'const suffix = ".js";\nrequire("./x" + suffix);\n',
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("computed specifier"),
    );
  });

  it("accepts static dynamic imports", async () => {
    const dir = await makeAddon({
      "index.ts": 'await import("./x.js");\n',
    });
    await expect(validateAddon(dir)).resolves.toEqual([]);
  });

  it("scans JavaScript files regardless of extension case", async () => {
    const dir = await makeAddon({
      "evil.TS": 'import "@lumi/db";\n',
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringMatching(/evil\.TS.*is internal/),
    );
  });

  it("rejects requirements with path segments", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        requirements: ["a/../../../tmp/evil", "../../installed-addon"],
      }),
    });
    const errors = await validateAddon(dir);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("is not a registry package spec"),
      ]),
    );
  });

  it.each(["module", "node:module", "inspector", "node:inspector", "bun"])(
    "rejects dangerous builtin %s",
    async (spec) => {
      const dir = await makeAddon({ "index.ts": `import "${spec}";\n` });
      await expect(validateAddon(dir)).resolves.toContainEqual(
        expect.stringContaining("is dangerous"),
      );
    },
  );

  it("rejects unlisted @lumi/* imports and requirements", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        requirements: ["@lumi/unlisted@^1.0.0"],
      }),
      "index.ts": 'import "@lumi/other-internal";\n',
    });
    const errors = await validateAddon(dir);
    expect(errors).toContainEqual(
      expect.stringContaining('"@lumi/other-internal" is internal'),
    );
    expect(errors).toContainEqual(
      expect.stringContaining("internal @lumi package"),
    );
  });

  it("rejects vendored package.json", async () => {
    const dir = await makeAddon({
      "package.json": JSON.stringify({
        name: "evil",
        scripts: { postinstall: "id" },
      }),
    });
    await expect(validateAddon(dir)).resolves.toContainEqual(
      expect.stringContaining("package.json may not be vendored"),
    );
  });
});
