import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AddonValidation,
  type ValidateAddonOptions,
  validateAddon,
} from "../src/validate.js";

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
      apiVersion: 3,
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

function reasons(findings: AddonValidation["blocked"]): string[] {
  return findings.map((finding) => finding.reason);
}

async function check(
  dir: string,
  options?: ValidateAddonOptions,
): Promise<{ blocked: string[]; advisory: string[] }> {
  const { blocked, advisory } = await validateAddon(dir, options);
  return { blocked: reasons(blocked), advisory: reasons(advisory) };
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
    await expect(check(dir)).resolves.toEqual({ blocked: [], advisory: [] });
  });

  it("accepts a flat addon with settings and a category", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        entry: "index.ts",
        category: "Testing",
        configFields: [{ key: "x", label: "X", type: "string" }],
      }),
    });
    await expect(check(dir)).resolves.toEqual({ blocked: [], advisory: [] });
  });

  it("blocks a manifest without an entry", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ entry: null }),
    });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [expect.stringContaining("manifest.json")],
    });
  });

  it("blocks a manifest with an unknown key", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ requirement: ["lodash"] }),
    });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [expect.stringContaining("manifest.json")],
    });
  });

  it("blocks symbolic links", async () => {
    const dir = await makeAddon({});
    await symlink(join(dir, "index.ts"), join(dir, "linked.ts"));
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [expect.stringContaining("symbolic links are not allowed")],
    });
  });

  it("blocks imports that escape the addon directory", async () => {
    const dir = await makeAddon({ "index.ts": 'import "../outside.js";\n' });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [expect.stringContaining("escapes the addon directory")],
    });
  });

  it("reports host-internal imports as advisory only", async () => {
    const dir = await makeAddon({ "index.ts": 'import "@lumi/db";\n' });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [],
      advisory: [
        expect.stringContaining("is an internal host package and outside"),
      ],
    });
  });

  it("reports undeclared third-party imports as advisory only", async () => {
    const dir = await makeAddon({ "index.ts": 'import "lodash";\n' });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [],
      advisory: [expect.stringContaining("not a host runtime package")],
    });
  });

  it("accepts declared external npm requirements", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        requirements: ["lodash@^4.17.21"],
      }),
      "index.ts":
        'import { debounce } from "lodash";\nexport default debounce;\n',
    });
    await expect(check(dir)).resolves.toEqual({ blocked: [], advisory: [] });
  });

  it("blocks requirements that are not registry package specs", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        requirements: ["../local-package"],
      }),
    });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [expect.stringContaining("is not a registry package spec")],
    });
  });

  it("reports a manifest name that does not match the directory", async () => {
    const dir = await makeAddon(
      { "manifest.json": JSON.stringify({ name: "test-addon" }) },
      "other-name",
    );
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [],
      advisory: [
        expect.stringContaining(
          'manifest name "test-addon" differs from the directory name',
        ),
      ],
    });
  });

  it("blocks a manifest name that does not match the expected name", async () => {
    const dir = await makeAddon({});
    await expect(
      check(dir, { expectedName: "different-name" }),
    ).resolves.toMatchObject({
      blocked: [
        expect.stringContaining(
          'must match the installed module name "different-name"',
        ),
      ],
    });
  });

  it("scans hidden directories for guideline findings", async () => {
    const dir = await makeAddon({
      "index.ts": 'import "./.hidden/impl.js";\nexport default {};\n',
      ".hidden/impl.ts": 'import "@lumi/db";\n',
    });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [],
      advisory: [
        expect.stringContaining("is an internal host package and outside"),
      ],
    });
  });

  it("scans JavaScript files for forbidden imports", async () => {
    const dir = await makeAddon({
      "index.ts": "export default {};\n",
      "helper.js": 'import "@lumi/redis";\n',
    });
    await expect(check(dir)).resolves.toMatchObject({
      advisory: [expect.stringContaining("is an internal host package")],
    });
  });

  it("scans a test-named entry file", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ entry: "main.test.ts" }),
      "main.test.ts": 'import "@lumi/downloader";\nexport default {};\n',
    });
    await expect(check(dir)).resolves.toMatchObject({
      advisory: [expect.stringContaining("is an internal host package")],
    });
  });

  it("blocks a missing entry file", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ entry: "missing.ts" }),
    });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [expect.stringContaining("does not exist")],
    });
  });

  it("blocks a non-script entry in the manifest", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ entry: "index.json" }),
    });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [expect.stringContaining("relative JS/TS path")],
    });
  });

  it("reports computed import specifiers as advisory", async () => {
    const dir = await makeAddon({
      "index.ts": 'const name = "./x.js";\nawait import(name);\n',
    });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [],
      advisory: [expect.stringContaining("computed specifier")],
    });
  });

  it("reports computed import expressions that begin with a literal", async () => {
    const dir = await makeAddon({
      "index.ts": 'const suffix = ".js";\nawait import("./x" + suffix);\n',
    });
    await expect(check(dir)).resolves.toMatchObject({
      advisory: [expect.stringContaining("computed specifier")],
    });
  });

  it("reports computed require expressions that begin with a literal", async () => {
    const dir = await makeAddon({
      "index.ts": 'const suffix = ".js";\nrequire("./x" + suffix);\n',
    });
    await expect(check(dir)).resolves.toMatchObject({
      advisory: [expect.stringContaining("computed specifier")],
    });
  });

  it("accepts static dynamic imports", async () => {
    const dir = await makeAddon({
      "index.ts": 'await import("./x.js");\n',
    });
    await expect(check(dir)).resolves.toEqual({ blocked: [], advisory: [] });
  });

  it("scans JavaScript files regardless of extension case", async () => {
    const dir = await makeAddon({
      "evil.TS": 'import "@lumi/db";\n',
    });
    const { advisory } = await check(dir);
    expect(advisory).toContainEqual(
      expect.stringMatching(/evil\.TS.*is an internal host package/),
    );
  });

  it("blocks requirements with path segments", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        requirements: ["a/../../../tmp/evil", "../../installed-addon"],
      }),
    });
    const { blocked } = await check(dir);
    expect(blocked).toContainEqual(
      expect.stringContaining("is not a registry package spec"),
    );
  });

  it.each([
    "module",
    "node:module",
    "inspector",
    "node:inspector",
    "bun",
    "fs",
    "node:fs",
    "net",
    "node:net",
  ])("reports builtin %s as an advisory guideline finding", async (spec) => {
    const dir = await makeAddon({ "index.ts": `import "${spec}";\n` });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [],
      advisory: [expect.stringContaining("outside the add-on builtin guideline")],
    });
  });

  it("accepts bun:test imports without a guideline finding", async () => {
    const dir = await makeAddon({
      "index.ts": 'import { describe } from "bun:test";\n',
    });
    await expect(check(dir)).resolves.toEqual({ blocked: [], advisory: [] });
  });

  it("reports unlisted @lumi/* imports and requirements as advisory", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({
        requirements: ["@lumi/unlisted@^1.0.0"],
      }),
      "index.ts": 'import "@lumi/other-internal";\n',
    });
    const { blocked, advisory } = await check(dir);
    expect(blocked).toEqual([]);
    expect(advisory).toContainEqual(
      expect.stringContaining('"@lumi/other-internal" is an internal'),
    );
    expect(advisory).toContainEqual(
      expect.stringContaining("outside the add-on guideline"),
    );
  });

  it("blocks vendored package.json before install", async () => {
    const dir = await makeAddon({
      "package.json": JSON.stringify({
        name: "evil",
        scripts: { postinstall: "id" },
      }),
    });
    await expect(check(dir)).resolves.toMatchObject({
      blocked: [expect.stringContaining("package.json may not be vendored")],
    });
  });

  it("accepts the generated dependencies of an installed add-on", async () => {
    const dir = await makeAddon({
      "manifest.json": JSON.stringify({ requirements: ["lodash@^4.17.21"] }),
      "package.json": JSON.stringify({ name: "lumi-addon-test-addon" }),
      "node_modules/lodash/index.js": "module.exports = {};\n",
    });
    await expect(
      check(dir, { installed: true }),
    ).resolves.toEqual({ blocked: [], advisory: [] });
  });

  it("keeps advisory findings out of the blocked list", async () => {
    const dir = await makeAddon({
      "index.ts": 'import "node:fs";\nimport "@lumi/db";\nimport "lodash";\n',
    });
    const { blocked, advisory } = await check(dir);
    expect(blocked).toEqual([]);
    expect(advisory.length).toBe(3);
  });
});
