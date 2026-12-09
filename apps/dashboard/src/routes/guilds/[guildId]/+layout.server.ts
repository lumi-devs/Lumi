import { requireGuildAccess } from "#lib/server/auth.js";
import { guildIconUrl } from "#lib/server/discord.js";
import { getPrisma } from "#lib/server/prisma.js";
import type { LayoutServerLoad } from "./$types";

/** Modules that own a dedicated dashboard section. */
const SectionModules = ["economy", "tickets", "logs", "mod"] as const;
type SectionModule = (typeof SectionModules)[number];

export const load: LayoutServerLoad = async (event) => {
  const guildId = event.params.guildId ?? "";
  const access = await requireGuildAccess(event, guildId);
  const prisma = getPrisma();
  const [record, moduleRows] = await Promise.all([
    prisma.guild.findUnique({
      where: { id: guildId },
      select: {
        id: true,
        name: true,
        icon: true,
        ownerId: true,
        joinedAt: true,
        leftAt: true,
      },
    }),
    prisma.guildModule.findMany({
      where: { guildId, module: { in: [...SectionModules] } },
      select: { module: true, enabled: true },
    }),
  ]);
  const disabled = new Set(
    moduleRows.filter((row) => !row.enabled).map((row) => row.module),
  );
  const sections = Object.fromEntries(
    SectionModules.map((module) => [module, !disabled.has(module)]),
  ) as Record<SectionModule, boolean>;

  return {
    guild: {
      id: guildId,
      name: record?.name || access.name,
      iconUrl: guildIconUrl(guildId, record?.icon ?? access.icon),
      owner: access.owner,
      joinedAt: record?.joinedAt?.toISOString() ?? null,
      leftAt: record?.leftAt?.toISOString() ?? null,
      known: Boolean(record),
    },
    sections,
  };
};
