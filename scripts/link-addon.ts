import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PackageSpecRe =
  /^(?:@[a-zA-Z0-9][a-zA-Z0-9._-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*(?:@[0-9A-Za-z.*+^~<>=|_ -]+)?$/;

function isSafePackageSpec(spec: unknown): spec is string {
  return typeof spec === "string" && PackageSpecRe.test(spec);
}

function printUsage(): void {
  console.log(`
Lumi Add-on Linker (Redbot-style addpath / local cog linking)

Usage:
  bun run addon:link <path-to-addon>
  bun run addon:unlink <addon-name>

Examples:
  bun run addon:link ../lumi-addons/confessions
  bun run addon:link /path/to/my-custom-addon
  bun run addon:unlink confessions
`);
}

function linkAddon(targetInput: string): void {
  const resolved = path.resolve(targetInput);
  if (!fs.existsSync(resolved)) {
    console.error(`Error: Path "${resolved}" does not exist.`);
    process.exit(1);
  }

  const manifestPath = path.join(resolved, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    console.error(`Error: No manifest.json found at "${manifestPath}".`);
    process.exit(1);
  }

  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as Record<
      string,
      unknown
    >;
  } catch (error) {
    console.error(`Error parsing manifest.json:`, error);
    process.exit(1);
  }

  const name = String(manifest.name || path.basename(resolved));
  const addonsDir = path.resolve("data/addons");
  fs.mkdirSync(addonsDir, { recursive: true });

  const destLink = path.join(addonsDir, name);
  if (fs.existsSync(destLink)) {
    const stat = fs.lstatSync(destLink);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(destLink);
    } else {
      console.error(
        `Error: "${destLink}" already exists and is a regular file/directory.`,
      );
      process.exit(1);
    }
  }

  fs.symlinkSync(resolved, destLink, "dir");
  console.log(`✅ Successfully linked add-on "${name}":`);
  console.log(`   data/addons/${name} -> ${resolved}`);

  if (
    Array.isArray(manifest.requirements) &&
    manifest.requirements.length > 0
  ) {
    const rawReqs: unknown[] = manifest.requirements;
    const invalidReqs = rawReqs.filter((req) => !isSafePackageSpec(req));
    if (invalidReqs.length > 0) {
      console.error(
        `Error: Invalid package spec(s) in manifest.requirements: ${invalidReqs.map(String).join(", ")}`,
      );
      process.exit(1);
    }

    const reqs = rawReqs as string[];
    console.log(`\n📦 Installing manifest requirements: ${reqs.join(", ")}`);
    const result = spawnSync(
      "bun",
      ["add", "--production", "--ignore-scripts", "--no-save", ...reqs],
      { cwd: resolved, stdio: "inherit" },
    );
    if (result.error) {
      console.warn(
        "Warning: Could not automatically install requirements:",
        result.error,
      );
    } else if (result.status !== 0) {
      console.warn(
        `Warning: bun add exited with status ${result.status ?? "unknown"}`,
      );
    }
  }

  console.log(`\n💡 To run or test this add-on:`);
  console.log(`   - If Lumi is running: /owner reload module:${name}`);
  console.log(`   - If Lumi is offline: bun run dev:bot\n`);
}

function unlinkAddon(name: string): void {
  const target = path.resolve("data/addons", name);
  if (!fs.existsSync(target)) {
    console.log(`Add-on "${name}" is not currently linked in data/addons.`);
    return;
  }

  const stat = fs.lstatSync(target);
  if (!stat.isSymbolicLink()) {
    console.error(
      `Error: "${target}" is not a symbolic link. Remove it manually to prevent accidental data loss.`,
    );
    process.exit(1);
  }

  fs.unlinkSync(target);
  console.log(
    `🗑️  Successfully unlinked add-on "${name}" from data/addons/${name}.`,
  );
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    printUsage();
    process.exit(args.length === 0 ? 1 : 0);
  }

  const [first, second] = args;
  if (first === "unlink" || first === "--unlink") {
    if (!second) {
      console.error("Error: Missing add-on name to unlink.");
      printUsage();
      process.exit(1);
    }
    unlinkAddon(second);
    return;
  }

  if (first?.startsWith("--unlink=")) {
    const name = first.slice("--unlink=".length);
    if (!name) {
      console.error("Error: Missing add-on name to unlink.");
      printUsage();
      process.exit(1);
    }
    unlinkAddon(name);
    return;
  }

  if (!first) {
    printUsage();
    process.exit(1);
  }

  linkAddon(first);
}

main();
