import type { ChatInputCommandInteraction, Guild } from "discord.js";
import { requireGuild as requireSharedGuild } from "../../shared/guards.js";

const AmountFormat = new Intl.NumberFormat("en-US");

export function formatMoney(symbol: string, amount: bigint | number): string {
  const formatted = AmountFormat.format(
    typeof amount === "bigint" ? amount : Math.trunc(amount),
  );
  return symbol ? `${symbol} ${formatted}` : formatted;
}

export async function requireGuild(
  interaction: ChatInputCommandInteraction,
): Promise<Guild | null> {
  return requireSharedGuild(
    interaction,
    "Economy commands can only be used inside a server.",
  );
}
