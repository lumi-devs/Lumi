import type { ModuleLoader } from "@lumi/module-runtime";
import type { InvalidationBus } from "@lumi/redis";
import type { PrismaClient } from "@prisma/client";

export interface GuildModuleToggleOptions {
  moduleLoader: Pick<ModuleLoader, "setEnabled">;
  prisma?: PrismaClient;
  syncCommands?: (guildId: string) => Promise<void>;
  invalidation?: Pick<InvalidationBus, "invalidate">;
  guildId: string;
  moduleName: string;
  enabled: boolean;
}

/** Persists a guild module state change, updates the runtime loader, and syncs commands. */
export async function setGuildModuleEnabled(
  options: GuildModuleToggleOptions,
): Promise<void> {
  const {
    moduleLoader,
    prisma,
    syncCommands,
    invalidation,
    guildId,
    moduleName,
    enabled,
  } = options;
  if (prisma) {
    await prisma.guild.upsert({
      where: { id: guildId },
      update: {},
      create: { id: guildId },
    });
    await prisma.guildModule.upsert({
      where: { guildId_module: { guildId, module: moduleName } },
      update: { enabled },
      create: { guildId, module: moduleName, enabled },
    });
  }
  await moduleLoader.setEnabled(moduleName, guildId, enabled);
  await invalidation?.invalidate([
    `modules:${guildId}:${moduleName}:${enabled ? "1" : "0"}`,
  ]);
  await syncCommands?.(guildId);
}

export interface GuildModuleDeleteOptions {
  readonly prisma?: PrismaClient;
  readonly invalidation?: Pick<InvalidationBus, "invalidate">;
  readonly guildId: string;
  readonly moduleName: string;
}

/** Removes a stale guild-module enablement row (module is no longer loaded). */
export async function deleteGuildModuleState(
  options: GuildModuleDeleteOptions,
): Promise<number> {
  if (!options.prisma) return 0;
  const { count } = await options.prisma.guildModule.deleteMany({
    where: { guildId: options.guildId, module: options.moduleName },
  });
  await options.invalidation?.invalidate([
    `modules:${options.guildId}:${options.moduleName}:0`,
    `modules:${options.guildId}:${options.moduleName}:1`,
  ]);
  return count;
}

export class ModuleManager {
  constructor(
    private readonly moduleLoader: ModuleLoader,
    private readonly prisma: PrismaClient,
    private readonly syncCommands: (guildId: string) => Promise<void>,
    private readonly invalidation?: Pick<InvalidationBus, "invalidate">,
  ) {}

  async enable(guildId: string, moduleName: string): Promise<void> {
    await this.setEnabled(guildId, moduleName, true);
  }

  async disable(guildId: string, moduleName: string): Promise<void> {
    await this.setEnabled(guildId, moduleName, false);
  }

  private async setEnabled(
    guildId: string,
    moduleName: string,
    enabled: boolean,
  ): Promise<void> {
    await setGuildModuleEnabled({
      moduleLoader: this.moduleLoader,
      prisma: this.prisma,
      syncCommands: this.syncCommands,
      invalidation: this.invalidation,
      guildId,
      moduleName,
      enabled,
    });
  }
}
