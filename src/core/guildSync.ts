import type { ModuleLoader } from "@lumi/module-runtime";
import type { Logger } from "@lumi/observability";
import type { PermitRepository } from "@lumi/permits";
import type { PrismaClient } from "@prisma/client";
import type { Guild } from "discord.js";

export interface GuildSyncOptions {
  prisma: PrismaClient;
  permits: PermitRepository;
  moduleLoader: ModuleLoader;
  logger: Logger;
}

interface ModuleSeed {
  readonly name: string;
  readonly defaultEnabled?: boolean | undefined;
}

export interface GuildSync {
  seedModuleEnablement(modules: readonly ModuleSeed[]): Promise<void>;
  syncRecord(guild: Guild): Promise<void>;
  syncModules(guildId: string): Promise<void>;
  markLeft(guildId: string): Promise<void>;
}

export function createGuildSync(options: GuildSyncOptions): GuildSync {
  const { prisma, permits, moduleLoader, logger } = options;

  async function syncRecord(guild: Guild): Promise<void> {
    try {
      await prisma.guild.upsert({
        where: { id: guild.id },
        update: {
          name: guild.name,
          icon: guild.iconURL({ size: 128 }),
          ownerId: guild.ownerId,
          leftAt: null,
        },
        create: {
          id: guild.id,
          name: guild.name,
          icon: guild.iconURL({ size: 128 }),
          ownerId: guild.ownerId,
        },
      });
      await permits.seedBuiltinPermits(guild.id);
    } catch (error) {
      logger.warn("Could not sync guild", { guildId: guild.id, error });
    }
  }
  async function markLeft(guildId: string): Promise<void> {
    try {
      await prisma.guild.update({
        where: { id: guildId },
        data: { leftAt: new Date() },
      });
    } catch (error) {
      logger.warn("Could not mark guild as left", { guildId, error });
    }
  }

  async function seedModuleEnablement(
    modules: readonly ModuleSeed[],
  ): Promise<void> {
    const moduleNames = modules.map((module) => module.name);
    const [guilds, existing] = await Promise.all([
      prisma.guild.findMany({
        where: { leftAt: null },
        select: { id: true },
      }),
      prisma.guildModule.findMany({
        select: { guildId: true, module: true },
      }),
    ]);

    const present = new Set(
      existing.map((row) => `${row.guildId}\0${row.module}`),
    );
    const missing = guilds.flatMap((guild) =>
      modules
        .filter((module) => !present.has(`${guild.id}\0${module.name}`))
        .map((module) => ({
          guildId: guild.id,
          module: module.name,
          enabled: module.defaultEnabled !== false,
        })),
    );
    if (missing.length > 0) {
      await prisma.guildModule.createMany({
        data: missing,
        skipDuplicates: true,
      });
    }

    const disabledRows = await prisma.guildModule.findMany({
      where: { enabled: false },
      select: { guildId: true, module: true },
    });
    moduleLoader.seedEnablement({
      moduleNames,
      guildIds: guilds.map((guild) => guild.id),
      disabled: disabledRows,
    });
  }

  async function syncModules(guildId: string): Promise<void> {
    const modules = moduleLoader
      .listAll()
      .map((module) => module.manifest);
    if (modules.length > 0) {
      await prisma.guildModule.createMany({
        data: modules.map((module) => ({
          guildId,
          module: module.name,
          enabled: module.defaultEnabled !== false,
        })),
        skipDuplicates: true,
      });
    }

    const rows = await prisma.guildModule.findMany({
      where: { guildId },
      select: { module: true, enabled: true },
    });
    moduleLoader.applyGuildEnablement(
      guildId,
      rows.filter((row) => !row.enabled).map((row) => row.module),
    );
  }

  return {
    seedModuleEnablement,
    syncRecord,
    syncModules,
    markLeft,
  };
}
