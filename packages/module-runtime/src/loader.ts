import { type Dirent, realpathSync } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type {
  Disposer,
  ModuleDefinition,
  ModuleServices,
} from "@lumi/module-kit";
import { logger } from "@lumi/observability";
import { type ModuleManifest, validateManifest } from "./manifest.js";
import { satisfiesRange } from "./semver.js";

const DEFAULT_MODULE_INIT_TIMEOUT_MS = 30_000;

async function withInitTimeout<T>(
  name: string,
  timeoutMs: number,
  task: Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `Module "${name}" onLoad timed out after ${timeoutMs / 1000}s`,
            ),
          );
        }, timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type ModuleSummary = Pick<
  ModuleManifest,
  | "name"
  | "displayName"
  | "emoji"
  | "description"
  | "version"
  | "category"
  | "configFields"
  | "configKey"
> & {
  origin: "bundled" | "addon";
};

export interface ModuleLoaderOptions {
  botVersion: string;
  moduleInitTimeoutMs?: number;
}

export interface AddonFinding {
  readonly code: string;
  readonly reason: string;
}

export interface AddonValidation {
  readonly blocked: readonly AddonFinding[];
  readonly advisory: readonly AddonFinding[];
}

export interface AddonValidatorOptions {
  readonly expectedName?: string;
  readonly installed: boolean;
}

export type AddonValidator = (
  dir: string,
  options: AddonValidatorOptions,
) => Promise<AddonValidation>;

export interface LoadedModule {
  manifest: ModuleManifest;
  definition: ModuleDefinition;
  path: string;
  origin: "bundled" | "addon";
}

export interface ModuleLoadFailure {
  readonly module: string;
  readonly error: string;
}

export interface ModuleLoadResult {
  readonly loaded: LoadedModule[];
  readonly failed: ModuleLoadFailure[];
}

export class ModuleLoadError extends Error {
  constructor(readonly failed: readonly ModuleLoadFailure[]) {
    super(
      `Failed to load ${failed.length} module(s): ${failed
        .map((failure) => `${failure.module} (${failure.error})`)
        .join("; ")}`,
    );
    this.name = "ModuleLoadError";
  }
}

export interface EnablementSeed {
  readonly moduleNames: readonly string[];
  readonly guildIds: readonly string[];
  readonly disabled: ReadonlyArray<{
    readonly guildId: string;
    readonly module: string;
  }>;
}

function enablementKey(guildId: string, moduleName: string): string {
  return `${guildId}:${moduleName}`;
}

export function isMissingPath(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

let importGeneration = 0;
const moduleGenerations = new Map<string, number>();
let reloadPluginRegistered = false;
let resolvingGenerationImport = false;

function findModuleGeneration(
  importerPath: string,
): { root: string; generation: number } | null {
  let match: { root: string; generation: number } | null = null;
  for (const [root, generation] of moduleGenerations) {
    if (
      importerPath.startsWith(root + sep) &&
      (!match || root.length > match.root.length)
    ) {
      match = { root, generation };
    }
  }
  return match;
}

function ensureReloadPlugin(): void {
  if (reloadPluginRegistered || typeof Bun === "undefined") return;
  reloadPluginRegistered = true;
  Bun.plugin({
    name: "lumi-module-reload",
    setup(build) {
      build.onResolve({ filter: /^\./ }, (args) => {
        if (resolvingGenerationImport || !args.importer) return undefined;

        const q = args.importer.indexOf("?");
        const importer = q === -1 ? args.importer : args.importer.slice(0, q);
        const match = findModuleGeneration(importer);
        if (!match) return undefined;

        resolvingGenerationImport = true;
        try {
          const resolved = Bun.resolveSync(args.path, dirname(importer));
          const realResolved = realpathSync(resolved);
          if (!realResolved.startsWith(match.root + sep)) {
            return undefined;
          }
          return { path: `${realResolved}?v=${match.generation}` };
        } catch {
          return undefined;
        } finally {
          resolvingGenerationImport = false;
        }
      });
    },
  });
}

function normalizeVersionBound(
  bound: string,
  defaultOperator: ">=" | "<=",
): string {
  const trimmed = bound.trim();
  if (/^(>=|<=|>|<|=|\^|~|\*|x|X)/.test(trimmed) || /\s|\|\|/.test(trimmed)) {
    return trimmed;
  }
  return `${defaultOperator}${trimmed}`;
}

function checkBotVersionCompatibility(
  manifest: ModuleManifest,
  botVersion: string,
): string | null {
  if (manifest.minBotVersion) {
    const range = normalizeVersionBound(manifest.minBotVersion, ">=");
    if (!satisfiesRange(botVersion, range)) {
      return `requires bot version ${manifest.minBotVersion} (running ${botVersion})`;
    }
  }
  if (manifest.maxBotVersion) {
    const range = normalizeVersionBound(manifest.maxBotVersion, "<=");
    if (!satisfiesRange(botVersion, range)) {
      return `supports bot version up to ${manifest.maxBotVersion} (running ${botVersion})`;
    }
  }
  return null;
}

export type DependencyIssue =
  | { dependency: string; reason: "missing" }
  | {
      dependency: string;
      reason: "unsatisfied";
      required: string;
      found: string;
    };

export function checkDependencies(
  dependencies: Readonly<Record<string, string>>,
  available: ReadonlyMap<string, string>,
): DependencyIssue[] {
  const issues: DependencyIssue[] = [];
  for (const [dependency, range] of Object.entries(dependencies)) {
    const found = available.get(dependency);
    if (found === undefined) {
      issues.push({ dependency, reason: "missing" });
    } else if (!satisfiesRange(found, range)) {
      issues.push({
        dependency,
        reason: "unsatisfied",
        required: range,
        found,
      });
    }
  }
  return issues;
}

function describeDependencyIssues(issues: readonly DependencyIssue[]): string {
  return issues
    .map((issue) =>
      issue.reason === "missing"
        ? `${issue.dependency} is not loaded`
        : `${issue.dependency}@${issue.required} (found ${issue.found})`,
    )
    .join(", ");
}

export class ModuleLoader {
  private modules = new Map<string, LoadedModule>();
  private moduleServices = new Map<string, ModuleServices>();
  private moduleDisposers = new Map<string, Disposer[]>();
  private roots: Array<{ path: string; origin: "bundled" | "addon" }> = [];
  private dependents = new Map<string, Set<string>>();
  private readonly botVersion: string;
  private readonly moduleInitTimeoutMs: number;
  private servicesResolver?: (
    moduleName: string,
    origin: "bundled" | "addon",
  ) => ModuleServices;
  private addonValidator?: AddonValidator;
  private knownModules = new Set<string>();
  private knownGuilds = new Set<string>();
  private disabledModules = new Set<string>();

  constructor(options: ModuleLoaderOptions) {
    if (!options.botVersion) {
      throw new Error(
        "ModuleLoader requires the bot version so manifest version bounds are enforced.",
      );
    }
    this.botVersion = options.botVersion;
    this.moduleInitTimeoutMs =
      options.moduleInitTimeoutMs ?? DEFAULT_MODULE_INIT_TIMEOUT_MS;
  }

  setServicesResolver(
    resolver: (
      moduleName: string,
      origin: "bundled" | "addon",
    ) => ModuleServices,
  ): void {
    this.servicesResolver = resolver;
  }

  setAddonValidator(validator: AddonValidator): void {
    this.addonValidator = validator;
  }

  private async assertAddonValid(
    dir: string,
    manifest: ModuleManifest,
  ): Promise<void> {
    const validator = this.addonValidator;
    if (!validator) {
      throw new Error(
        `Add-on "${manifest.name}" cannot be loaded without an add-on validator.`,
      );
    }
    const { blocked, advisory } = await validator(dir, { installed: true });
    if (advisory.length > 0) {
      logger.warn(
        `Add-on "${manifest.name}" has ${advisory.length} guideline finding(s): ${advisory
          .map((finding) => finding.reason)
          .join("; ")}`,
      );
    }
    if (blocked.length > 0) {
      throw new Error(
        `Add-on "${manifest.name}" failed validation: ${blocked
          .map((finding) => finding.reason)
          .join("; ")}`,
      );
    }
  }

  private resolveModuleServices(
    name: string,
    origin: "bundled" | "addon",
  ): ModuleServices {
    if (!this.servicesResolver) {
      throw new Error(
        "ModuleLoader requires a services resolver before loading modules.",
      );
    }
    return this.servicesResolver(name, origin);
  }

  private addDependent(dependency: string, dependent: string): void {
    const set = this.dependents.get(dependency);
    if (set) set.add(dependent);
    else this.dependents.set(dependency, new Set([dependent]));
  }

  private removeModuleState(moduleName: string): void {
    this.modules.delete(moduleName);
    this.moduleServices.delete(moduleName);
    this.moduleDisposers.delete(moduleName);
    this.knownModules.delete(moduleName);
    this.dependents.delete(moduleName);
    for (const set of this.dependents.values()) {
      set.delete(moduleName);
    }
  }

  private async runDisposers(moduleName: string): Promise<void> {
    const disposers = this.moduleDisposers.get(moduleName);
    if (!disposers) return;
    this.moduleDisposers.delete(moduleName);
    for (const dispose of disposers) {
      try {
        await dispose();
      } catch (error) {
        logger.error(`Failed to dispose module ${moduleName}:`, error);
      }
    }
  }

  addRoot(path: string, origin: "bundled" | "addon"): void {
    this.roots.push({ path: resolve(path), origin });
  }

  async discover(): Promise<LoadedModule[]> {
    const discovered: LoadedModule[] = [];

    for (const root of this.roots) {
      await this.discoverDirectory(root.path, root.origin, discovered, 0);
    }

    const seen = new Set<string>();
    return discovered
      .filter((module) => {
        const name = module.manifest.name;
        if (seen.has(name)) {
          logger.error(
            `Duplicate module "${name}" in ${module.path}; skipping.`,
          );
          return false;
        }
        seen.add(name);
        return true;
      })
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  private async buildLoadedModule(
    dir: string,
    origin: "bundled" | "addon",
    manifest: ModuleManifest,
  ): Promise<LoadedModule> {
    const definition = await this.loadDefinition(dir, manifest, origin);
    return {
      manifest,
      definition,
      path: dir,
      origin,
    };
  }

  private async discoverDirectory(
    dir: string,
    origin: "bundled" | "addon",
    discovered: LoadedModule[],
    depth: number,
  ): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (!isMissingPath(error)) {
        logger.error(`Error discovering modules in ${dir}:`, error);
      }
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules" || entry.name === "data") continue;

      const modulePath = join(dir, entry.name);
      const manifest = await this.readManifest(modulePath);
      if (!manifest) {
        if (origin === "bundled" && depth < 4) {
          await this.discoverDirectory(
            modulePath,
            origin,
            discovered,
            depth + 1,
          );
        }
        continue;
      }

      discovered.push(
        await this.buildLoadedModule(modulePath, origin, manifest),
      );
    }
  }

  private async readManifest(dir: string): Promise<ModuleManifest | null> {
    let content: string;
    try {
      content = await readFile(join(dir, "manifest.json"), "utf-8");
    } catch (error) {
      if (!isMissingPath(error)) {
        logger.error(`Failed to read manifest in ${dir}:`, error);
      }
      return null;
    }

    try {
      return validateManifest(JSON.parse(content));
    } catch (error) {
      throw new Error(`Invalid manifest in ${dir}`, { cause: error });
    }
  }

  private entryPath(dir: string, entry: string): string | null {
    const root = resolve(dir);
    const target = resolve(root, entry);
    return target.startsWith(root + sep) ? target : null;
  }

  private async loadDefinition(
    dir: string,
    manifest: ModuleManifest,
    origin: "bundled" | "addon",
  ): Promise<ModuleDefinition> {
    if (origin === "addon") {
      await this.assertAddonValid(dir, manifest);
    }

    const entryPath = this.entryPath(dir, manifest.entry);
    if (!entryPath) {
      throw new Error(
        `Module ${manifest.name} has an unsafe entry path "${manifest.entry}".`,
      );
    }

    let realRoot: string | undefined;
    let previousGeneration: number | undefined;
    try {
      const resolved = await Promise.all([
        realpath(resolve(dir)),
        realpath(entryPath),
      ]);
      realRoot = resolved[0];
      const realEntry = resolved[1];
      if (!realEntry.startsWith(realRoot + sep)) {
        throw new Error(
          `Module ${manifest.name} entry "${manifest.entry}" resolves outside the module directory.`,
        );
      }

      ensureReloadPlugin();
      importGeneration += 1;
      const generation = importGeneration;
      previousGeneration = moduleGenerations.get(realRoot);
      moduleGenerations.set(realRoot, generation);

      const mod = (await import(`${realEntry}?v=${generation}`)) as {
        default?: ModuleDefinition;
      };
      const definition = mod.default;
      if (!definition) {
        throw new Error(`Module ${manifest.name} has no default export.`);
      }
      if (definition.name !== manifest.name) {
        throw new Error(
          `Module name mismatch: ${definition.name} !== ${manifest.name}.`,
        );
      }
      return definition;
    } catch (error) {
      if (realRoot !== undefined) {
        if (previousGeneration === undefined) {
          moduleGenerations.delete(realRoot);
        } else {
          moduleGenerations.set(realRoot, previousGeneration);
        }
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to load module ${manifest.name}: ${detail}`, {
        cause: error,
      });
    }
  }

  private findConflict(
    moduleName: string,
    manifest: ModuleManifest,
    available: ReadonlyMap<string, string>,
  ): string | null {
    const direct = manifest.conflicts.find(
      (other) => other !== moduleName && available.has(other),
    );
    if (direct) return direct;

    for (const [existingName, existing] of this.modules) {
      if (
        existingName !== moduleName &&
        existing.manifest.conflicts.includes(moduleName)
      ) {
        return existingName;
      }
    }
    return null;
  }

  private async loadSingleModule(
    module: LoadedModule,
    available: ReadonlyMap<string, string>,
  ): Promise<LoadedModule> {
    const name = module.manifest.name;
    if (this.modules.has(name)) {
      throw new Error(`Module "${name}" is already loaded.`);
    }

    const versionIssue = checkBotVersionCompatibility(
      module.manifest,
      this.botVersion,
    );
    if (versionIssue) {
      throw new Error(`Module "${name}" ${versionIssue}.`);
    }

    const conflict = this.findConflict(name, module.manifest, available);
    if (conflict) {
      throw new Error(`Module "${name}" conflicts with "${conflict}".`);
    }

    const dependencyIssues = checkDependencies(
      module.manifest.dependencies,
      available,
    );
    if (dependencyIssues.length > 0) {
      throw new Error(
        `Module "${name}" has unmet dependencies: ${describeDependencyIssues(dependencyIssues)}.`,
      );
    }

    const moduleServices = this.resolveModuleServices(name, module.origin);
    let disposers: Disposer[] = [];
    try {
      const init = Promise.resolve(module.definition.onLoad?.(moduleServices));
      disposers =
        (await withInitTimeout(name, this.moduleInitTimeoutMs, init)) ?? [];
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Module "${name}" failed to initialize: ${detail}`, {
        cause: error,
      });
    }

    for (const dep of Object.keys(module.manifest.dependencies)) {
      this.addDependent(dep, name);
    }
    this.moduleServices.set(name, moduleServices);
    this.modules.set(name, module);
    this.moduleDisposers.set(name, Array.isArray(disposers) ? disposers : []);
    this.knownModules.add(name);
    return module;
  }

  async loadOne(module: LoadedModule): Promise<LoadedModule> {
    const available = new Map<string, string>();
    for (const [name, existing] of this.modules) {
      available.set(name, existing.manifest.version);
    }
    return this.loadSingleModule(module, available);
  }

  async loadAll(discovered: LoadedModule[]): Promise<ModuleLoadResult> {
    const { ordered, cyclic } = this.sortModules(discovered);
    if (cyclic.length > 0) {
      throw new Error(
        `Module dependency cycle detected: ${cyclic.join(", ")}.`,
      );
    }

    const available = new Map<string, string>();
    for (const [name, existing] of this.modules) {
      available.set(name, existing.manifest.version);
    }

    const failed: ModuleLoadFailure[] = [];
    for (const module of ordered) {
      try {
        await this.loadSingleModule(module, available);
        available.set(module.manifest.name, module.manifest.version);
      } catch (error) {
        failed.push({
          module: module.manifest.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (failed.length > 0) {
      throw new ModuleLoadError(failed);
    }

    return { loaded: Array.from(this.modules.values()), failed: [] };
  }

  private sortModules(modules: LoadedModule[]): {
    ordered: LoadedModule[];
    cyclic: string[];
  } {
    const graph = new Map<string, Set<string>>();
    const inDegree = new Map<string, number>();
    const moduleMap = new Map<string, LoadedModule>();

    for (const module of modules) {
      const name = module.manifest.name;
      moduleMap.set(name, module);
      graph.set(name, new Set());
      inDegree.set(name, 0);
    }

    for (const module of modules) {
      const name = module.manifest.name;
      for (const dep of Object.keys(module.manifest.dependencies)) {
        const dependents = graph.get(dep);
        if (!dependents) continue;
        dependents.add(name);
        inDegree.set(name, (inDegree.get(name) ?? 0) + 1);
      }
    }

    const queue = Array.from(inDegree.entries())
      .filter(([, degree]) => degree === 0)
      .map(([name]) => name);

    const ordered: LoadedModule[] = [];
    for (let head = 0; head < queue.length; head++) {
      const name = queue[head]!;
      const module = moduleMap.get(name);
      if (module) ordered.push(module);

      for (const dependent of graph.get(name) ?? []) {
        const degree = (inDegree.get(dependent) ?? 0) - 1;
        inDegree.set(dependent, degree);
        if (degree === 0) queue.push(dependent);
      }
    }

    const orderedNames = new Set(ordered.map((module) => module.manifest.name));
    const cyclic = modules
      .filter((module) => !orderedNames.has(module.manifest.name))
      .map((module) => module.manifest.name);

    return { ordered, cyclic };
  }

  seedEnablement(seed: EnablementSeed): void {
    this.knownModules = new Set(seed.moduleNames);
    this.knownGuilds = new Set(seed.guildIds);
    this.disabledModules = new Set(
      seed.disabled.map(({ guildId, module }) =>
        enablementKey(guildId, module),
      ),
    );
  }

  applyGuildEnablement(
    guildId: string,
    disabledModules: readonly string[],
  ): void {
    this.knownGuilds.add(guildId);
    const prefix = `${guildId}:`;
    for (const key of this.disabledModules) {
      if (key.startsWith(prefix)) this.disabledModules.delete(key);
    }
    for (const moduleName of disabledModules) {
      this.disabledModules.add(enablementKey(guildId, moduleName));
    }
  }

  setEnabled(
    moduleName: string,
    guildId: string,
    enabled: boolean,
  ): Promise<void> {
    if (this.knownModules.has(moduleName)) {
      this.knownGuilds.add(guildId);
      const key = enablementKey(guildId, moduleName);
      if (enabled) this.disabledModules.delete(key);
      else this.disabledModules.add(key);
    }
    return Promise.resolve();
  }

  isEnabled(guildId: string, moduleName: string): boolean {
    if (!this.knownModules.has(moduleName)) return false;
    if (!this.knownGuilds.has(guildId)) return false;
    return !this.disabledModules.has(enablementKey(guildId, moduleName));
  }

  async reload(moduleName: string): Promise<void> {
    const module = this.modules.get(moduleName);
    if (!module) return;

    const freshManifest = await this.readManifest(module.path);
    if (!freshManifest) {
      throw new Error(
        `Failed to read or validate manifest for module "${moduleName}" during reload.`,
      );
    }
    if (freshManifest.name !== moduleName) {
      throw new Error(
        `Module name mismatch during reload: expected "${moduleName}", got "${freshManifest.name}".`,
      );
    }

    const versionIssue = checkBotVersionCompatibility(
      freshManifest,
      this.botVersion,
    );
    if (versionIssue) {
      throw new Error(`Module "${moduleName}" ${versionIssue}.`);
    }

    const available = new Map<string, string>();
    for (const [name, loaded] of this.modules) {
      if (name !== moduleName) {
        available.set(name, loaded.manifest.version);
      }
    }

    const conflict = this.findConflict(moduleName, freshManifest, available);
    if (conflict) {
      throw new Error(
        `Module "${moduleName}" conflicts with loaded module "${conflict}".`,
      );
    }

    const dependencyIssues = checkDependencies(
      freshManifest.dependencies,
      available,
    );
    if (dependencyIssues.length > 0) {
      throw new Error(
        `Module "${moduleName}" has unmet dependencies: ${describeDependencyIssues(dependencyIssues)}.`,
      );
    }

    const definition = await this.loadDefinition(
      module.path,
      freshManifest,
      module.origin,
    );

    const services =
      this.moduleServices.get(moduleName) ??
      this.resolveModuleServices(moduleName, module.origin);

    const previousManifest = module.manifest;
    const previousDefinition = module.definition;

    try {
      await module.definition.onUnload?.(services);
    } catch (error) {
      logger.error(
        `Error during onUnload while reloading module "${moduleName}":`,
        error,
      );
    } finally {
      await this.runDisposers(moduleName);
    }

    try {
      const disposers = await withInitTimeout(
        moduleName,
        this.moduleInitTimeoutMs,
        Promise.resolve(definition.onLoad?.(services)),
      );
      module.manifest = freshManifest;
      module.definition = definition;
      this.moduleServices.set(moduleName, services);
      this.moduleDisposers.set(
        moduleName,
        Array.isArray(disposers) ? disposers : [],
      );
      for (const set of this.dependents.values()) {
        set.delete(moduleName);
      }
      for (const dep of Object.keys(freshManifest.dependencies)) {
        this.addDependent(dep, moduleName);
      }
    } catch (error) {
      logger.error(
        `Error during onLoad while reloading module "${moduleName}":`,
        error,
      );
      await this.runDisposers(moduleName);
      module.manifest = previousManifest;
      module.definition = previousDefinition;
      this.moduleServices.set(moduleName, services);
      this.modules.set(moduleName, module);
      try {
        const restoredDisposers = await withInitTimeout(
          moduleName,
          this.moduleInitTimeoutMs,
          Promise.resolve(previousDefinition.onLoad?.(services)),
        );
        this.moduleDisposers.set(
          moduleName,
          Array.isArray(restoredDisposers) ? restoredDisposers : [],
        );
      } catch (rollbackError) {
        logger.error(
          `Failed to roll back module "${moduleName}" after reload failure:`,
          rollbackError,
        );
        this.removeModuleState(moduleName);
      }
      throw error;
    }
  }

  async unload(moduleName: string): Promise<LoadedModule[]> {
    const module = this.modules.get(moduleName);
    if (!module) return [];

    const toUnload = new Set<string>([moduleName]);
    const queue = [moduleName];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const deps = this.dependents.get(current);
      if (deps) {
        for (const dep of deps) {
          if (!toUnload.has(dep) && this.modules.has(dep)) {
            toUnload.add(dep);
            queue.push(dep);
          }
        }
      }
    }

    const visited = new Set<string>();
    const visiting = new Set<string>();
    const order: string[] = [];
    const visit = (name: string): void => {
      if (visited.has(name) || visiting.has(name) || !toUnload.has(name)) {
        return;
      }
      visiting.add(name);
      for (const dependent of this.dependents.get(name) ?? []) {
        if (toUnload.has(dependent)) {
          visit(dependent);
        }
      }
      visiting.delete(name);
      visited.add(name);
      order.push(name);
    };

    for (const name of toUnload) {
      visit(name);
    }

    const removed: LoadedModule[] = [];
    for (const name of order) {
      const mod = this.modules.get(name);
      if (!mod) continue;
      removed.push(mod);
      const services =
        this.moduleServices.get(name) ??
        this.resolveModuleServices(name, mod.origin);
      try {
        await mod.definition.onUnload?.(services);
      } catch (error) {
        logger.error(`Failed to unload module ${name}:`, error);
      }
      await this.runDisposers(name);
      this.removeModuleState(name);
      try {
        moduleGenerations.delete(realpathSync(resolve(mod.path)));
      } catch {
        // Directory may already be removed during uninstall
      }
    }

    return removed;
  }

  getModule(moduleName: string): LoadedModule | undefined {
    return this.modules.get(moduleName);
  }

  listAll(): LoadedModule[] {
    return Array.from(this.modules.values());
  }

  listGlobal(): ModuleSummary[] {
    return Array.from(this.modules.values()).map((module) => ({
      name: module.manifest.name,
      displayName: module.manifest.displayName,
      emoji: module.manifest.emoji,
      description: module.manifest.description,
      version: module.manifest.version,
      category: module.manifest.category,
      configFields: module.manifest.configFields,
      configKey: module.manifest.configKey,
      origin: module.origin,
    }));
  }
}

export function createModuleLoader(options: ModuleLoaderOptions): ModuleLoader {
  return new ModuleLoader(options);
}
