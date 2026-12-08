import type { UserDataDeletionResult } from "@lumi/module-kit";
import { errorMessage } from "@lumi/module-kit";
import type { ModuleLoader } from "@lumi/module-runtime";
import type { BotServices } from "./contracts.js";
import { servicesForModule } from "./modules.js";

export interface UserDataFailure {
  module: string;
  error: string;
}

export interface UserDataExport {
  guildId: string;
  userId: string;
  exportedAt: string;
  modules: Record<string, unknown>;
  failures: UserDataFailure[];
}

export interface UserDataDeletion {
  guildId: string;
  userId: string;
  deleted: number;
  anonymised: number;
  modules: Record<string, UserDataDeletionResult | null>;
  failures: UserDataFailure[];
}

export interface DataLifecycleService {
  exportUserData(guildId: string, userId: string): Promise<UserDataExport>;
  deleteUserData(guildId: string, userId: string): Promise<UserDataDeletion>;
}

interface DataLifecycleOptions {
  loader: Pick<ModuleLoader, "listAll">;
  services: BotServices;
  concurrency?: number;
  timeoutMs?: number;
}

const DefaultConcurrency = 4;
const DefaultModuleTimeoutMs = 10_000;

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function mapWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let index = 0;

  async function next(): Promise<void> {
    while (index < items.length) {
      const current = items[index++]!;
      await worker(current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
}

export function createDataLifecycleService(
  options: DataLifecycleOptions,
): DataLifecycleService {
  const {
    loader,
    services,
    concurrency = DefaultConcurrency,
    timeoutMs = DefaultModuleTimeoutMs,
  } = options;

  return {
    async exportUserData(guildId, userId): Promise<UserDataExport> {
      const modules: Record<string, unknown> = {};
      const failures: UserDataFailure[] = [];
      const targets = loader
        .listAll()
        .filter((module) =>
          Boolean(module.definition.dataLifecycle?.exportUserData),
        );

      await mapWithConcurrency(targets, concurrency, async (module) => {
        const name = module.manifest.name;
        const hook = module.definition.dataLifecycle!.exportUserData!;
        try {
          modules[name] = await withTimeout(
            hook(servicesForModule(services, name), guildId, userId),
            timeoutMs,
            `exportUserData(${name})`,
          );
        } catch (error) {
          failures.push({
            module: name,
            error: errorMessage(error),
          });
        }
      });

      return {
        guildId,
        userId,
        exportedAt: new Date().toISOString(),
        modules,
        failures,
      };
    },

    async deleteUserData(guildId, userId): Promise<UserDataDeletion> {
      const modules: Record<string, UserDataDeletionResult | null> = {};
      const failures: UserDataFailure[] = [];
      let deleted = 0;
      let anonymised = 0;
      const targets = loader
        .listAll()
        .filter((module) =>
          Boolean(module.definition.dataLifecycle?.deleteUserData),
        );

      await mapWithConcurrency(targets, concurrency, async (module) => {
        const name = module.manifest.name;
        const hook = module.definition.dataLifecycle!.deleteUserData!;
        try {
          const result = await withTimeout(
            hook(servicesForModule(services, name), guildId, userId),
            timeoutMs,
            `deleteUserData(${name})`,
          );
          modules[name] = result ?? null;
          deleted += result?.deleted ?? 0;
          anonymised += result?.anonymised ?? 0;
        } catch (error) {
          failures.push({
            module: name,
            error: errorMessage(error),
          });
        }
      });

      return {
        guildId,
        userId,
        deleted,
        anonymised,
        modules,
        failures,
      };
    },
  };
}
