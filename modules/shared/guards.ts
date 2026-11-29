import { requireGuildId as extractGuildId } from "@lumi/foundation";
import type { Guild } from "discord.js";
import { type ReplyTarget, replyError } from "./replies.js";

/**
 * Interaction-like object that may carry a guild ID and/or cached Guild.
 */
export type GuildInteraction = ReplyTarget & {
  guildId: string | null;
  guild?: Guild | null;
};

/**
 * Ensures the interaction occurred inside a guild, replying with an ephemeral
 * "Server Only" error card and returning `null` if not.
 */
export async function requireGuildId(
  interaction: GuildInteraction,
  message = "This command can only be used inside a server.",
): Promise<string | null> {
  const guildId = extractGuildId(interaction.guildId);
  if (guildId) return guildId;
  await replyError(interaction, "Server Only", message);
  return null;
}

/**
 * Ensures the interaction occurred inside a cached guild, replying with an
 * ephemeral "Server Only" error card and returning `null` if not.
 */
export async function requireGuild(
  interaction: GuildInteraction,
  message = "This command can only be used inside a server.",
): Promise<Guild | null> {
  if (interaction.guild) return interaction.guild;
  await replyError(interaction, "Server Only", message);
  return null;
}
