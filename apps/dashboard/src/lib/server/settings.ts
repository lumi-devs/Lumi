import { getPrisma } from "./prisma.js";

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
