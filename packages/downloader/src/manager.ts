import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { errorMessage } from "@lumi/foundation";
import type { ModuleManifest } from "@lumi/module-runtime";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { isMissingPath, pathExists } from "./fs.js";
import { checkout, clone, fetch, head, originUrl } from "./git.js";
import { assertSafeRepoUrl } from "./network.js";
import { repoNameFromUrl } from "./repoName.js";
import { AddonStorage, NameRe } from "./storage.js";
import type {
  AddonLogger,
  AddonNotifier,
  AddonRuntime,
  AddonRuntimeProvider,
  AutoUpdateReport,
  AutoUpdateState,
  InstalledAddon,
  ModuleInfo,
  RepoRecord,
  RepoUpdateResult,
  UpdateFailure,
} from "./types.js";
import { validateAddon } from "./validate.js";

const AutoUpdateKey = "lumi:addons:autoupdate";
const BranchRe = /^[a-zA-Z0-9_.][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_.-]+)*$/;

function isValidBranchName(ref: string): boolean {
  if (!BranchRe.test(ref) || ref.includes("..")) return false;
  return ref
    .split("/")
    .every(
      (segment) =>
        segment !== "." && segment !== ".." && !segment.endsWith(".lock"),
    );
}
const DefaultAutoUpdate: AutoUpdateState = {
  enabled: false,
  intervalMinutes: 360,
  lastCheckedAt: null,
};

const NoopLogger: AddonLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface AddonManagerOptions {
  readonly prisma: PrismaClient;
  readonly redis: Redis;
  readonly runtime: AddonRuntimeProvider;
  readonly root?: string;
  readonly logger?: AddonLogger;
  readonly notify?: AddonNotifier;
}

function assertModuleName(name: string): void {
  if (!NameRe.test(name)) {
    throw new Error(`Invalid add-on name "${name}".`);
  }
}

export class AddonManager {
  private readonly prisma: PrismaClient;
  private readonly redis: Redis;
  private readonly runtimeProvider: AddonRuntimeProvider;
  private readonly storage: AddonStorage;
  private readonly logger: AddonLogger;
  private readonly notify?: AddonNotifier;
  private queue: Promise<unknown> = Promise.resolve();
  private autoUpdateRunning = false;

  constructor(options: AddonManagerOptions) {
    this.prisma = options.prisma;
    this.redis = options.redis;
    this.runtimeProvider = options.runtime;
    this.storage = new AddonStorage(resolve(options.root ?? process.cwd()));
    this.logger = options.logger ?? NoopLogger;
    this.notify = options.notify;
  }

  private get runtime(): AddonRuntime {
    return this.runtimeProvider();
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async requireRepo(name: string) {
    const repo = await this.prisma.downloaderRepo.findUnique({
      where: { name },
    });
    if (!repo) throw new Error(`Repository "${name}" is not tracked.`);
    return repo;
  }

  private async restoreRepo(
    dir: string,
    commit: string | null,
    url: string,
    branch: string | null,
  ): Promise<void> {
    if (commit) {
      await checkout(dir, commit);
      return;
    }
    await rm(dir, { recursive: true, force: true });
    await clone(url, dir, branch);
  }

  async listRepos(): Promise<RepoRecord[]> {
    const repos = await this.prisma.downloaderRepo.findMany({
      include: { _count: { select: { modules: true } } },
      orderBy: { name: "asc" },
    });
    return repos.map((repo) => ({
      id: repo.id,
      name: repo.name,
      url: repo.url,
      branch: repo.branch,
      commit: repo.commit,
      installed: repo._count.modules,
    }));
  }

  async addRepo(
    name: string,
    url: string,
    branch?: string,
  ): Promise<RepoRecord> {
    assertSafeRepoUrl(url);
    const repoName = name.trim() || repoNameFromUrl(url);
    if (!NameRe.test(repoName)) {
      throw new Error(
        "Repository names must be lowercase letters, digits, and dashes.",
      );
    }
    const ref = branch?.trim() || null;
    if (ref && !isValidBranchName(ref)) {
      throw new Error("Branch name is not a valid git ref.");
    }

    return this.run(async () => {
      if (
        await this.prisma.downloaderRepo.findUnique({
          where: { name: repoName },
        })
      ) {
        throw new Error(`Repository "${repoName}" is already tracked.`);
      }

      await mkdir(this.storage.reposDir, { recursive: true });
      const dir = this.storage.repoDir(repoName);

      if (await pathExists(join(dir, ".git"))) {
        const existingOrigin = await originUrl(dir);
        if (existingOrigin !== url) {
          throw new Error(
            `Existing repository at "${dir}" has origin "${existingOrigin ?? "none"}" which does not match "${url}".`,
          );
        }
        const commit = await head(dir);
        const repo = await this.prisma.downloaderRepo.create({
          data: { name: repoName, url, branch: ref, commit },
        });
        this.logger.info(`Adopted existing clone for ${repoName}.`);
        return { ...repo, installed: 0 };
      }

      await rm(dir, { recursive: true, force: true });
      const staging = join(
        this.storage.reposDir,
        `.${repoName}-${randomUUID()}`,
      );
      try {
        await clone(url, staging, ref);
        await rename(staging, dir);
      } catch (error) {
        await rm(staging, { recursive: true, force: true });
        throw new Error(`Clone failed: ${errorMessage(error)}`);
      }

      const commit = await head(dir);
      const repo = await this.prisma.downloaderRepo.create({
        data: { name: repoName, url, branch: ref, commit },
      });
      return { ...repo, installed: 0 };
    });
  }

  async removeRepo(name: string): Promise<void> {
    return this.run(async () => {
      const repo = await this.requireRepo(name);
      const installed = await this.prisma.downloaderModule.count({
        where: { repoId: repo.id },
      });
      if (installed > 0) {
        throw new Error(
          `Uninstall ${installed} add-on(s) from "${name}" before removing it.`,
        );
      }
      await rm(this.storage.repoDir(name), { recursive: true, force: true });
      await this.prisma.downloaderRepo.delete({ where: { id: repo.id } });
    });
  }

  async listRepoModules(name: string): Promise<ModuleInfo[]> {
    const repo = await this.requireRepo(name);
    const installedRows = await this.prisma.downloaderModule.findMany({
      where: { repoId: repo.id },
    });
    const installed = new Set(installedRows.map((row) => row.name));
    const dir = this.storage.repoDir(name);
    const entries = await readdir(dir, { withFileTypes: true }).catch(
      (error: unknown) => {
        if (!isMissingPath(error)) {
          this.logger.warn(`Could not list ${dir}: ${errorMessage(error)}`);
        }
        return [];
      },
    );

    const candidates = entries.filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        entry.name !== "node_modules",
    );
    const modules = await Promise.all(
      candidates.map(async (entry): Promise<ModuleInfo | null> => {
        const manifest = await this.storage
          .readManifest(join(dir, entry.name))
          .catch(() => null);
        if (!manifest) return null;
        return {
          name: manifest.name,
          displayName: manifest.displayName,
          emoji: manifest.emoji,
          description: manifest.description,
          version: manifest.version,
          installed: installed.has(manifest.name),
        };
      }),
    );

    return modules
      .filter((module): module is ModuleInfo => module !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async install(repoName: string, moduleName: string): Promise<void> {
    assertModuleName(moduleName);

    return this.run(async () => {
      const repo = await this.requireRepo(repoName);
      const source = join(this.storage.repoDir(repoName), moduleName);

      if (!(await pathExists(join(source, "manifest.json")))) {
        throw new Error(
          `Module "${moduleName}" was not found in "${repoName}".`,
        );
      }

      const errors = await validateAddon(source);
      if (errors.length > 0) {
        throw new Error(
          `Validation failed:\n${errors.map((error) => `• ${error}`).join("\n")}`,
        );
      }

      const manifest = await this.storage.readManifest(source);
      const existing = await this.prisma.downloaderModule.findUnique({
        where: { name: manifest.name },
        include: { repo: true },
      });
      if (existing) {
        throw new Error(
          `"${manifest.name}" is already installed from "${existing.repo.name}".`,
        );
      }
      if (this.runtime.has(manifest.name)) {
        throw new Error(
          `"${manifest.name}" is already provided by a bundled module.`,
        );
      }

      await this.assertNoConflicts(manifest);

      const target = this.storage.addonDir(manifest.name);
      let committed = false;
      try {
        await this.stageAndInstall(source, target, manifest);
        committed = true;
        await this.prisma.downloaderModule.create({
          data: {
            name: manifest.name,
            repoId: repo.id,
            version: manifest.version,
            commit: repo.commit,
          },
        });
        await this.runtime.mount(manifest.name);
      } catch (error) {
        if (committed) {
          await rm(target, { recursive: true, force: true });
        }
        await this.prisma.downloaderModule
          .delete({ where: { name: manifest.name } })
          .catch((cleanupError: unknown) => {
            this.logger.warn(
              `Could not remove the install record for ${manifest.name}: ${errorMessage(cleanupError)}`,
            );
          });
        throw error;
      }

      this.logger.info(`Installed ${manifest.name} from ${repoName}.`);
    });
  }

  private async stageAndInstall(
    source: string,
    target: string,
    manifest: ModuleManifest,
  ): Promise<void> {
    const staging = await this.storage.stageModule(source);
    try {
      const stagedErrors = await validateAddon(staging, {
        expectedName: manifest.name,
      });
      if (stagedErrors.length > 0) {
        throw new Error(
          `Validation failed after staging:\n${stagedErrors.map((error) => `• ${error}`).join("\n")}`,
        );
      }
      await this.storage.installRequirements(
        staging,
        manifest.requirements,
        manifest.name,
      );
      await this.storage.commitModule(staging, target);
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  }

  private async rollbackUpdate(
    applied: ReadonlyArray<{
      name: string;
      version: string | null;
      commit: string | null;
    }>,
    repoDir: string,
    oldCommit: string | null,
    repoUrl: string,
    branch: string | null,
    repoName: string,
  ): Promise<void> {
    for (const appliedModule of applied) {
      try {
        const target = this.storage.addonDir(appliedModule.name);
        await rm(target, { recursive: true, force: true });
        await cp(this.storage.backupDir(appliedModule.name), target, {
          recursive: true,
          force: true,
        });
        await this.prisma.downloaderModule.update({
          where: { name: appliedModule.name },
          data: {
            version: appliedModule.version,
            commit: appliedModule.commit,
          },
        });
        await this.runtime.reload(appliedModule.name);
      } catch (error) {
        this.logger.warn(
          `Could not roll back ${appliedModule.name}: ${errorMessage(error)}`,
        );
      }
    }
    await this.restoreRepo(repoDir, oldCommit, repoUrl, branch).catch(
      (error: unknown) => {
        this.logger.warn(
          `Could not restore ${repoName}: ${errorMessage(error)}`,
        );
      },
    );
    for (const appliedModule of applied) {
      await rm(this.storage.backupDir(appliedModule.name), {
        recursive: true,
        force: true,
      }).catch((error: unknown) => {
        this.logger.warn(
          `Could not clean up backup for ${appliedModule.name}: ${errorMessage(error)}`,
        );
      });
    }
  }

  private async assertNoConflicts(manifest: ModuleManifest): Promise<void> {
    for (const conflict of manifest.conflicts) {
      if (conflict !== manifest.name && this.runtime.has(conflict)) {
        throw new Error(
          `"${manifest.name}" conflicts with loaded module "${conflict}".`,
        );
      }
    }

    const installed = await this.prisma.downloaderModule.findMany();
    for (const row of installed) {
      if (row.name !== manifest.name && manifest.conflicts.includes(row.name)) {
        throw new Error(
          `"${manifest.name}" conflicts with installed add-on "${row.name}".`,
        );
      }
    }

    const manifests = await Promise.all(
      installed
        .filter((row) => row.name !== manifest.name)
        .map(async (row) => ({
          row,
          manifest: await this.storage
            .readManifest(this.storage.addonDir(row.name))
            .catch(() => null),
        })),
    );
    for (const other of manifests) {
      if (other.manifest?.conflicts.includes(manifest.name)) {
        throw new Error(
          `Installed add-on "${other.row.name}" conflicts with "${manifest.name}".`,
        );
      }
    }
  }

  async uninstall(moduleName: string): Promise<void> {
    return this.run(async () => {
      assertModuleName(moduleName);
      await this.runtime.unmount(moduleName).catch((error) => {
        this.logger.warn(
          `Could not unmount ${moduleName}: ${errorMessage(error)}`,
        );
      });
      await rm(this.storage.addonDir(moduleName), {
        recursive: true,
        force: true,
      });
      await rm(this.storage.backupDir(moduleName), {
        recursive: true,
        force: true,
      });
      await this.prisma.downloaderModule
        .delete({ where: { name: moduleName } })
        .catch((error: unknown) => {
          this.logger.warn(
            `Could not remove the install record for ${moduleName}: ${errorMessage(error)}`,
          );
        });
    });
  }

  async setPinned(moduleName: string, pinned: boolean): Promise<void> {
    assertModuleName(moduleName);
    await this.prisma.downloaderModule.update({
      where: { name: moduleName },
      data: { pinned },
    });
  }

  async listInstalled(): Promise<InstalledAddon[]> {
    const rows = await this.prisma.downloaderModule.findMany({
      include: { repo: { select: { name: true } } },
      orderBy: { name: "asc" },
    });
    return rows.map((row) => ({
      name: row.name,
      version: row.version,
      commit: row.commit,
      pinned: row.pinned,
      installedAt: row.installedAt,
      repoName: row.repo.name,
    }));
  }

  async updateRepo(name: string): Promise<RepoUpdateResult> {
    return this.run(async () => {
      const repo = await this.requireRepo(name);
      const dir = this.storage.repoDir(name);

      if (!(await pathExists(join(dir, ".git")))) {
        await rm(dir, { recursive: true, force: true });
        await clone(repo.url, dir, repo.branch);
      }

      const oldCommit = await head(dir);
      const fetched = await fetch(repo.url, dir, repo.branch);
      const newCommit = fetched ?? (await head(dir));
      if (!newCommit) throw new Error(`Repository "${name}" has no commits.`);

      if (newCommit === oldCommit) {
        await this.prisma.downloaderRepo.update({
          where: { id: repo.id },
          data: { commit: newCommit },
        });
        return {
          repo: name,
          oldCommit,
          newCommit,
          changed: false,
          updated: [],
          pinned: [],
          failures: [],
        };
      }

      const modules = await this.prisma.downloaderModule.findMany({
        where: { repoId: repo.id },
      });
      const tracked = modules.filter((entry) => !entry.pinned);
      const pinned = modules
        .filter((entry) => entry.pinned)
        .map((entry) => entry.name);
      const failures: UpdateFailure[] = [];

      try {
        await checkout(dir, newCommit);
      } catch (error) {
        await this.restoreRepo(dir, oldCommit, repo.url, repo.branch).catch(
          (restoreError) => {
            this.logger.warn(
              `Could not restore ${name}: ${errorMessage(restoreError)}`,
            );
          },
        );
        throw error;
      }

      for (const trackedModule of tracked) {
        const source = join(dir, trackedModule.name);
        const errors = await validateAddon(source).catch((error) => [
          errorMessage(error),
        ]);
        if (errors.length > 0) {
          failures.push({
            module: trackedModule.name,
            error: errors.join("; "),
          });
          continue;
        }
        try {
          const manifest = await this.storage.readManifest(source);
          await this.assertNoConflicts(manifest);
        } catch (error) {
          failures.push({
            module: trackedModule.name,
            error: errorMessage(error),
          });
        }
      }

      if (failures.length > 0) {
        await this.restoreRepo(dir, oldCommit, repo.url, repo.branch);
        return {
          repo: name,
          oldCommit,
          newCommit,
          changed: false,
          updated: [],
          pinned,
          failures,
        };
      }

      const applied: Array<{
        name: string;
        version: string | null;
        commit: string | null;
      }> = [];
      for (const trackedModule of tracked) {
        const target = this.storage.addonDir(trackedModule.name);
        const backup = this.storage.backupDir(trackedModule.name);
        try {
          await mkdir(this.storage.backupsDir, { recursive: true });
          await rm(backup, { recursive: true, force: true });
          await cp(target, backup, { recursive: true, force: true });
        } catch (error) {
          failures.push({
            module: trackedModule.name,
            error: errorMessage(error),
          });
          break;
        }

        applied.push({
          name: trackedModule.name,
          version: trackedModule.version,
          commit: trackedModule.commit,
        });
        try {
          const source = join(dir, trackedModule.name);
          const manifest = await this.storage.readManifest(source);
          await this.stageAndInstall(source, target, manifest);
          await this.prisma.downloaderModule.update({
            where: { name: trackedModule.name },
            data: { version: manifest.version, commit: newCommit },
          });
          await this.runtime.reload(trackedModule.name);
        } catch (error) {
          failures.push({
            module: trackedModule.name,
            error: errorMessage(error),
          });
          break;
        }
      }

      if (failures.length > 0) {
        await this.rollbackUpdate(
          applied,
          dir,
          oldCommit,
          repo.url,
          repo.branch,
          name,
        );
        return {
          repo: name,
          oldCommit,
          newCommit,
          changed: false,
          updated: [],
          pinned,
          failures,
        };
      }

      await this.prisma.downloaderRepo.update({
        where: { id: repo.id },
        data: { commit: newCommit },
      });
      for (const appliedModule of applied) {
        await rm(this.storage.backupDir(appliedModule.name), {
          recursive: true,
          force: true,
        });
      }

      return {
        repo: name,
        oldCommit,
        newCommit,
        changed: true,
        updated: applied.map((appliedModule) => appliedModule.name),
        pinned,
        failures,
      };
    });
  }

  async getAutoUpdate(): Promise<AutoUpdateState> {
    const raw = await this.redis.get(AutoUpdateKey);
    if (!raw) return { ...DefaultAutoUpdate };
    try {
      const parsed = JSON.parse(raw) as Partial<AutoUpdateState> | null;
      if (!parsed || typeof parsed !== "object")
        return { ...DefaultAutoUpdate };
      return { ...DefaultAutoUpdate, ...parsed };
    } catch (error) {
      this.logger.warn(
        `Ignoring unreadable auto-update state: ${errorMessage(error)}`,
      );
      return { ...DefaultAutoUpdate };
    }
  }

  async setAutoUpdate(
    patch: Partial<AutoUpdateState>,
  ): Promise<AutoUpdateState> {
    const next = { ...(await this.getAutoUpdate()), ...patch };
    await this.redis.set(AutoUpdateKey, JSON.stringify(next));
    return next;
  }

  async autoUpdate(): Promise<AutoUpdateReport | null> {
    if (this.autoUpdateRunning) return null;
    this.autoUpdateRunning = true;
    try {
      return await this.runAutoUpdate();
    } finally {
      this.autoUpdateRunning = false;
    }
  }

  private async runAutoUpdate(): Promise<AutoUpdateReport | null> {
    const state = await this.getAutoUpdate();
    if (!state.enabled) return null;

    const lastChecked = state.lastCheckedAt
      ? Date.parse(state.lastCheckedAt)
      : 0;
    if (Date.now() - lastChecked < state.intervalMinutes * 60_000) return null;

    const repos = await this.prisma.downloaderRepo.findMany({
      where: { modules: { some: {} } },
      select: { name: true },
      orderBy: { name: "asc" },
    });

    const updated: string[] = [];
    const failures: UpdateFailure[] = [];
    for (const repo of repos) {
      try {
        const report = await this.updateRepo(repo.name);
        updated.push(
          ...report.updated.map((moduleName) => `${repo.name}/${moduleName}`),
        );
        failures.push(
          ...report.failures.map((failure) => ({
            module: `${repo.name}/${failure.module}`,
            error: failure.error,
          })),
        );
      } catch (error) {
        failures.push({ module: repo.name, error: errorMessage(error) });
      }
    }

    await this.setAutoUpdate({ lastCheckedAt: new Date().toISOString() });
    for (const failure of failures) {
      this.logger.warn(
        `Auto-update failed for ${failure.module}: ${failure.error}`,
      );
    }

    const report = { checked: repos.length, updated, failures };
    if (
      this.notify &&
      (report.updated.length > 0 || report.failures.length > 0)
    ) {
      await this.notify(report).catch((error) =>
        this.logger.warn(
          `Failed to send auto-update report: ${errorMessage(error)}`,
        ),
      );
    }
    return report;
  }
}
