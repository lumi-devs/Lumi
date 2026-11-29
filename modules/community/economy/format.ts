import type { ChatInputCommandInteraction, Guild } from "discord.js";
import { requireGuild as requireSharedGuild } from "../../shared/guards.js";

export function formatMoney(symbol: string, amount: bigint | number): string {
  return `${symbol} **${amount}**`;
}

export async function requireGuild(
  interaction: ChatInputCommandInteraction,
): Promise<Guild | null> {
  return requireSharedGuild(
    interaction,
    "Economy commands can only be used inside a server.",
  );
}
