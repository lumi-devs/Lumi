import { requireGuildId as extractGuildId } from "@lumi/module-kit";
import type { Client, Guild } from "discord.js";
import { type ReplyTarget, replyError } from "./replies.js";

export type GuildInteraction = ReplyTarget & {
  guildId: string | null;
  guild?: Guild | null;
};

export async function requireGuildId(
  interaction: GuildInteraction,
  message = "This command can only be used inside a server.",
): Promise<string | null> {
  const guildId = extractGuildId(interaction.guildId);
  if (guildId) return guildId;
  await replyError(interaction, "Server Only", message);
  return null;
}

export async function requireGuild(
  interaction: GuildInteraction,
  message = "This command can only be used inside a server.",
): Promise<Guild | null> {
  if (interaction.guild) return interaction.guild;
  await replyError(interaction, "Server Only", message);
  return null;
}

export function isIgnoredId(
  ids: readonly string[],
  id: string | null | undefined,
): boolean {
  return Boolean(id && ids.includes(id));
}

export function isGuildOnThisProcess(
  client: Client,
  guild: { readonly shardId: number },
): boolean {
  const ids = client.shard?.ids;
  if (!ids || ids.length === 0) return true;
  return ids.includes(guild.shardId);
}
