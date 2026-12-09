import type { ModuleServices } from "@lumi/module-kit";
import type { AutocompleteInteraction } from "discord.js";

const RecentReasonsKey = "recent-reasons";
const NoReason = "No reason provided";
const MaxStoredReasons = 25;
const MaxChoiceLength = 100;

export function mergeRecentReasons(
  existing: readonly string[],
  reason: string,
): string[] {
  const trimmed = reason.trim();
  if (trimmed.length === 0 || trimmed === NoReason) return [...existing];
  const normalized = trimmed.toLowerCase();
  return [
    trimmed,
    ...existing.filter((entry) => entry.toLowerCase() !== normalized),
  ].slice(0, MaxStoredReasons);
}

export function filterRecentReasons(
  reasons: readonly string[],
  query: string,
): string[] {
  const normalized = query.trim().toLowerCase();
  const matches =
    normalized.length === 0
      ? reasons
      : reasons.filter((reason) => reason.toLowerCase().includes(normalized));
  return matches.slice(0, MaxStoredReasons);
}

export async function rememberReason(
  services: ModuleServices,
  guildId: string,
  reason: string,
): Promise<void> {
  try {
    const store = services.data.guild(guildId);
    await store.withLock(RecentReasonsKey, async () => {
      const existing = (await store.get<string[]>(RecentReasonsKey)) ?? [];
      await store.set(RecentReasonsKey, mergeRecentReasons(existing, reason));
    });
  } catch (error) {
    services.observability.logger.warn("[mod] could not store recent reasons", {
      guildId,
      error,
    });
  }
}

export async function readRecentReasons(
  services: ModuleServices,
  guildId: string,
): Promise<string[]> {
  try {
    const stored = await services.data
      .guild(guildId)
      .get<string[]>(RecentReasonsKey);
    return Array.isArray(stored)
      ? stored.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch (error) {
    services.observability.logger.warn("[mod] could not read recent reasons", {
      guildId,
      error,
    });
    return [];
  }
}

export async function reasonAutocomplete(
  interaction: AutocompleteInteraction,
  services: ModuleServices,
): Promise<void> {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== "reason" || !interaction.guildId) {
    await interaction.respond([]);
    return;
  }
  const reasons = await readRecentReasons(services, interaction.guildId);
  const choices = filterRecentReasons(reasons, String(focused.value ?? "")).map(
    (reason) => {
      const value = reason.slice(0, MaxChoiceLength);
      return { name: value, value };
    },
  );
  await interaction.respond(choices);
}
