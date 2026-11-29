import type { Prisma } from "@prisma/client";
import { getPrisma } from "./prisma.js";
import { isPrismaCode } from "./prismaErrors.js";
import { invalidateGuildConfig } from "./rpc.js";

export type GuildSettings = Record<string, unknown>;

export function asSettings(value: unknown): GuildSettings {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as GuildSettings)
    : {};
}

export async function readGuildSettings(
  guildId: string,
): Promise<GuildSettings> {
  const guild = await getPrisma().guild.findUnique({
    where: { id: guildId },
    select: { settings: true },
  });
  return asSettings(guild?.settings);
}

export async function ensureGuild(guildId: string): Promise<void> {
  await getPrisma().guild.upsert({
    where: { id: guildId },
    update: {},
    create: { id: guildId },
  });
}

async function mutateSettings(
  guildId: string,
  mutate: (settings: GuildSettings) => void,
): Promise<{ warning?: string }> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await getPrisma().$transaction(
        async (tx) => {
          const guild = await tx.guild.findUnique({
            where: { id: guildId },
            select: { settings: true },
          });
          const settings = asSettings(guild?.settings);
          mutate(settings);
          const value = settings as Prisma.InputJsonValue;
          await tx.guild.upsert({
            where: { id: guildId },
            update: { settings: value },
            create: { id: guildId, settings: value },
          });
        },
        { isolationLevel: "Serializable" },
      );
      const invalidation = await invalidateGuildConfig(guildId);
      return invalidation.ok
        ? {}
        : {
            warning: `${invalidation.error ?? "The bot could not refresh its configuration."} Changes will apply on the next bot restart.`,
          };
    } catch (error) {
      if (!isPrismaCode(error, "P2034") || attempt === 3) throw error;
    }
  }
  return {};
}

export async function setGuildSetting(
  guildId: string,
  key: string,
  value: unknown,
): Promise<{ warning?: string }> {
  return mutateSettings(guildId, (settings) => {
    settings[key] = value;
  });
}

export async function updateGuildSetting(
  guildId: string,
  key: string,
  updater: (current: unknown) => unknown,
): Promise<{ warning?: string }> {
  return mutateSettings(guildId, (settings) => {
    settings[key] = updater(settings[key]);
  });
}

export async function deleteGuildSetting(
  guildId: string,
  key: string,
): Promise<{ warning?: string }> {
  return mutateSettings(guildId, (settings) => {
    delete settings[key];
  });
}

export async function setGuildSettings(
  guildId: string,
  values: GuildSettings,
): Promise<{ warning?: string }> {
  return mutateSettings(guildId, (settings) => {
    Object.assign(settings, values);
  });
}
