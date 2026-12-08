import fs from "node:fs";
import path from "node:path";
import { validateAddon } from "@lumi/downloader";

function printUsage(): void {
  console.log(`
Lumi Add-on Linter & Static Validator

Usage:
  bun run addon:validate <path-to-addon>
  bun run addon:validate --all

Examples:
  bun run addon:validate data/addons/my-addon
  bun run addon:validate ../lumi-addons/confessions
`);
}

async function main(): Promise<void> {
  const target = process.argv[2];
  if (!target || target === "-h" || target === "--help") {
    printUsage();
    process.exit(target ? 0 : 1);
  }

  let pathsToValidate: string[] = [];

  if (target === "--all") {
    const addonsDir = path.resolve("data/addons");
    if (!fs.existsSync(addonsDir)) {
      console.log("No addons installed in data/addons.");
      process.exit(0);
    }
    pathsToValidate = fs
      .readdirSync(addonsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => path.join(addonsDir, d.name));
  } else {
    pathsToValidate = [path.resolve(target)];
  }

  let failed = 0;
  for (const dir of pathsToValidate) {
    const name = path.basename(dir);
    const { blocked, advisory } = await validateAddon(dir);
    if (blocked.length === 0) {
      console.log(
        `✅  [PASS] ${name}${advisory.length > 0 ? ` (${advisory.length} advisory finding(s))` : ""}`,
      );
    } else {
      failed++;
      console.error(`❌  [FAIL] ${name}:`);
      for (const finding of blocked) {
        console.error(`    ⛔ ${finding.reason}`);
      }
    }
    for (const finding of advisory) {
      console.warn(`    ⚠️  ${finding.reason}`);
    }
  }

  console.log(
    `\nValidation complete: ${pathsToValidate.length - failed}/${pathsToValidate.length} passed.`,
  );
  if (failed > 0) process.exit(1);
}

if (import.meta.main) {
  void main();
}
