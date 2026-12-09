import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { errorMessage } from "@lumi/module-kit";
import type { ModuleManifest } from "@lumi/module-runtime";
import { validateManifest } from "@lumi/module-runtime";
import { pathExists } from "./fs.js";

/**
 * Static guideline check for add-ons.
 *
 * Add-ons load in-process with the bot's own privileges. Nothing in this module
 * isolates them, and no finding below prevents an add-on from calling `fetch`,
 * reading `process.env` or importing `node:fs` at runtime. What it reports is
 * what a reviewer should look at:
 *
 * - `blocked` findings stop an install or a load because the add-on cannot work
 *   as packaged (unparsable manifest, missing entry, a tree the loader cannot
 *   follow, a dependency spec the installer cannot install).
 * - `advisory` findings are guidelines only. The installer shows their count and
 *   the CLI prints them; nothing is rejected because of them.
 */

export const RequirementRe =
  /^(?:@[a-zA-Z0-9][a-zA-Z0-9._-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*(?:@[0-9A-Za-z.*+^~<>=|_ -]+)?$/;

const RuntimePackages = new Set([
  "discord.js",
  "@discordjs/builders",
  "@discordjs/formatters",
  "zod",
  "@lumi/addon-kit",
  "@lumi/module-kit",
  "@lumi/ui",
]);

const ForbiddenPackages = new Set([
  "@lumi/db",
  "@lumi/cache",
  "@lumi/redis",
  "@lumi/module-runtime",
  "@lumi/downloader",
  "@lumi/permits",
  "@lumi/observability",
  "@lumi/scheduler",
  "@lumi/admin",
  "@lumi/core",
]);

const AllowedBuiltins = new Set([
  "crypto",
  "path",
  "util",
  "buffer",
  "events",
  "stream",
  "url",
  "assert",
]);

const AllowedBuiltinSpecs = new Set(["bun:test"]);

const BuiltinNames = new Set([
  ...AllowedBuiltins,
  ..."async_hooks bun child_process cluster console constants dgram diagnostics_channel dns domain ffi fs http http2 https inspector module net os perf_hooks process punycode querystring readline repl string_decoder sys timers tls trace_events tty v8 vm wasi worker_threads zlib".split(
    " ",
  ),
]);

const VendoredEntries = [
  "node_modules",
  ".npmrc",
  "bunfig.toml",
  "package.json",
];

const StaticCallArgument =
  /^\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\$]|\\.)*`)\s*[,)]/;
const UnscannableDynamicImportRe = /(?:^|[^.\w])import\s*\(\s*/g;
const UnscannableRequireRe = /(?:^|[^.\w])require\s*\(\s*/g;
const MetaRequireRe = /import\s*\.\s*meta\s*\.\s*require\s*\(/;

export type AddonFindingSeverity = "blocked" | "advisory";

export interface AddonFinding {
  readonly severity: AddonFindingSeverity;
  readonly code: string;
  readonly reason: string;
}

export interface AddonValidation {
  readonly blocked: readonly AddonFinding[];
  readonly advisory: readonly AddonFinding[];
  readonly manifest: ModuleManifest | null;
}

export interface ValidateAddonOptions {
  readonly expectedName?: string;
  /**
   * An installed add-on carries a generated `package.json` and `node_modules`
   * from its declared requirements; only a pre-install tree must be free of them.
   */
  readonly installed?: boolean;
}

export function describeFindings(findings: readonly AddonFinding[]): string {
  return findings.map((finding) => `• ${finding.reason}`).join("\n");
}

class Findings {
  private readonly blockedFindings: AddonFinding[] = [];
  private readonly advisoryFindings: AddonFinding[] = [];

  block(code: string, reason: string): void {
    this.blockedFindings.push({ severity: "blocked", code, reason });
  }

  advise(code: string, reason: string): void {
    this.advisoryFindings.push({ severity: "advisory", code, reason });
  }

  result(manifest: ModuleManifest | null): AddonValidation {
    return {
      blocked: this.blockedFindings,
      advisory: this.advisoryFindings,
      manifest,
    };
  }
}

function isScriptFile(name: string): boolean {
  return /\.(?:[cm]?[jt]sx?)$/i.test(name);
}

function hasUnscannableCall(source: string, pattern: RegExp): boolean {
  for (const match of source.matchAll(pattern)) {
    const index = (match.index ?? 0) + match[0].length;
    if (!StaticCallArgument.test(source.slice(index))) return true;
  }
  return false;
}

async function walk(
  dir: string,
  root: string,
  findings: Findings,
): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry): Promise<string[]> => {
      const full = join(dir, entry.name);
      const rel = relative(root, full);
      const info = await lstat(full).catch(() => null);
      if (!info) {
        findings.advise("path-unreadable", `${rel}: could not be inspected.`);
        return [];
      }

      if (info.isSymbolicLink()) {
        findings.block(
          "symlink",
          `${rel}: symbolic links are not allowed in add-ons.`,
        );
        return [];
      }

      if (info.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") return [];
        return walk(full, root, findings);
      }

      if (!info.isFile()) {
        findings.block(
          "unsupported-file",
          `${rel}: unsupported file type in add-ons.`,
        );
        return [];
      }
      if (info.nlink > 1) {
        findings.advise("hard-link", `${rel}: hard links are not expected.`);
      }
      return isScriptFile(entry.name) ? [full] : [];
    }),
  );
  return nested.flat();
}

function packageName(spec: string): string {
  const versionAt = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
  const bare = versionAt === -1 ? spec : spec.slice(0, versionAt);
  const segments = bare.split("/");
  return bare.startsWith("@")
    ? segments.slice(0, 2).join("/")
    : (segments[0] ?? bare);
}

function builtinName(spec: string): string {
  return spec.replace(/^(?:node|bun):/, "");
}

function checkImport(
  spec: string,
  file: string,
  root: string,
  requirements: string[],
  findings: Findings,
): void {
  const rel = relative(root, file);

  if (spec.startsWith(".")) {
    const target = resolve(dirname(file), spec);
    if (target !== root && !target.startsWith(root + sep)) {
      findings.block(
        "import-escape",
        `${rel}: import "${spec}" escapes the addon directory.`,
      );
    }
    return;
  }

  if (spec.startsWith("node:") || spec.startsWith("bun:")) {
    if (
      !AllowedBuiltins.has(builtinName(spec)) &&
      !AllowedBuiltinSpecs.has(spec)
    ) {
      findings.advise(
        "builtin",
        `${rel}: "${spec}" is outside the add-on builtin guideline (${[...AllowedBuiltins].join(", ")}).`,
      );
    }
    return;
  }

  if (BuiltinNames.has(spec)) {
    if (!AllowedBuiltins.has(spec)) {
      findings.advise(
        "builtin",
        `${rel}: "${spec}" is outside the add-on builtin guideline (${[...AllowedBuiltins].join(", ")}).`,
      );
    }
    return;
  }

  const pkg = packageName(spec);
  if (
    ForbiddenPackages.has(pkg) ||
    (pkg.startsWith("@lumi/") && !RuntimePackages.has(pkg))
  ) {
    findings.advise(
      "internal-package",
      `${rel}: "${pkg}" is an internal host package and outside the add-on guideline.`,
    );
    return;
  }
  if (RuntimePackages.has(pkg)) return;
  if (requirements.some((requirement) => packageName(requirement) === pkg))
    return;

  findings.advise(
    "undeclared-package",
    `${rel}: "${pkg}" is not a host runtime package and is not listed in manifest requirements.`,
  );
}

function checkUnscannableImports(
  source: string,
  file: string,
  root: string,
  findings: Findings,
): void {
  const rel = relative(root, file);
  if (MetaRequireRe.test(source)) {
    findings.advise(
      "computed-import",
      `${rel}: import.meta.require cannot be checked statically.`,
    );
  }
  if (hasUnscannableCall(source, UnscannableDynamicImportRe)) {
    findings.advise(
      "computed-import",
      `${rel}: dynamic import() with a computed specifier cannot be checked statically.`,
    );
  }
  if (hasUnscannableCall(source, UnscannableRequireRe)) {
    findings.advise(
      "computed-import",
      `${rel}: require() with a computed specifier cannot be checked statically.`,
    );
  }
}

export async function validateAddon(
  dir: string,
  options: ValidateAddonOptions = {},
): Promise<AddonValidation> {
  const findings = new Findings();
  const root = resolve(dir);
  const rootInfo = await lstat(root).catch(() => null);
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) {
    findings.block(
      "root",
      "add-on root must be a real directory, not a symbolic link.",
    );
    return findings.result(null);
  }

  let manifest: ModuleManifest;
  try {
    manifest = validateManifest(
      JSON.parse(await readFile(join(root, "manifest.json"), "utf-8")),
    );
  } catch (error) {
    findings.block("manifest", `manifest.json: ${errorMessage(error)}`);
    return findings.result(null);
  }

  if (options.expectedName) {
    if (manifest.name !== options.expectedName) {
      findings.block(
        "manifest-name",
        `manifest name "${manifest.name}" must match the installed module name "${options.expectedName}".`,
      );
    }
  } else if (manifest.name !== basename(root)) {
    findings.advise(
      "manifest-name",
      `manifest name "${manifest.name}" differs from the directory name.`,
    );
  }

  const entryFile = resolve(root, manifest.entry);
  const entryInfo = await lstat(entryFile).catch(() => null);
  if (!entryFile.startsWith(root + sep)) {
    findings.block(
      "entry",
      `entry "${manifest.entry}" escapes the addon directory.`,
    );
  } else if (!isScriptFile(entryFile)) {
    findings.block(
      "entry",
      `entry "${manifest.entry}" must be a JavaScript or TypeScript file.`,
    );
  } else if (!entryInfo?.isFile() || entryInfo.isSymbolicLink()) {
    findings.block(
      "entry",
      `entry "${manifest.entry}" does not exist or is not a regular file.`,
    );
  }

  for (const requirement of manifest.requirements) {
    if (!RequirementRe.test(requirement)) {
      findings.block(
        "requirement",
        `requirement "${requirement}" is not a registry package spec.`,
      );
      continue;
    }
    const pkg = packageName(requirement);
    if (
      ForbiddenPackages.has(pkg) ||
      (pkg.startsWith("@lumi/") && !RuntimePackages.has(pkg))
    ) {
      findings.advise(
        "internal-requirement",
        `requirement "${requirement}" is an internal @lumi package and outside the add-on guideline.`,
      );
    }
  }

  if (!options.installed) {
    const vendoredHits = await Promise.all(
      VendoredEntries.map(async (vendored) =>
        (await pathExists(join(root, vendored))) ? vendored : null,
      ),
    );
    for (const vendored of vendoredHits) {
      if (vendored) {
        findings.block(
          "vendored",
          `${vendored} may not be vendored; declare dependencies in manifest requirements.`,
        );
      }
    }
  }

  const files = await walk(root, root, findings);
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const sources = await Promise.all(
    files.map(async (file) => ({
      file,
      source: await readFile(file, "utf-8"),
    })),
  );
  for (const { file, source } of sources) {
    checkUnscannableImports(source, file, root, findings);
    for (const imported of transpiler.scanImports(source)) {
      checkImport(imported.path, file, root, manifest.requirements, findings);
    }
  }

  return findings.result(manifest);
}
